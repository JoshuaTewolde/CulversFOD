// Sends email through Brevo's transactional API.
// DRY_RUN (the default) only logs; set DRY_RUN = "false" and the BREVO_API_KEY
// secret to really send.

const BREVO_URL = "https://api.brevo.com/v3/smtp/email";

export function isDryRun(env) {
    return env.DRY_RUN !== "false";
}

function maskEmail(email) {
    const [user, domain] = email.split("@");
    return `${user.slice(0, 2)}***@${domain}`;
}

// Returns { ok: true } or { ok: false, permanent: boolean, error }.
// permanent means retrying will not help (for example, a rejected address).
export async function sendEmail(env, { to, subject, html, text, unsubUrl }) {
    const headers = {};
    if (unsubUrl) {
        headers["List-Unsubscribe"] = `<${unsubUrl}>`;
        headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
    }

    if (isDryRun(env)) {
        console.log(`[dry run] email to ${maskEmail(to)}: ${subject}`);
        if (Array.isArray(env.OUTBOX)) env.OUTBOX.push({ to, subject, html, text, headers });
        return { ok: true };
    }

    if (!env.BREVO_API_KEY) return { ok: false, permanent: false, error: "BREVO_API_KEY is not set" };

    let res;
    try {
        res = await fetch(BREVO_URL, {
            method: "POST",
            headers: {
                "api-key": env.BREVO_API_KEY,
                "content-type": "application/json",
                accept: "application/json",
            },
            body: JSON.stringify({
                sender: { name: env.FROM_NAME || "Culver's FOD", email: env.FROM_EMAIL },
                to: [{ email: to }],
                subject,
                htmlContent: html,
                textContent: text,
                headers,
            }),
        });
    } catch (err) {
        return { ok: false, permanent: false, error: String(err) };
    }
    if (res.ok) return { ok: true };

    const body = await res.text().catch(() => "");
    // 400 = Brevo rejected this message (bad address, blocked contact). 401/403/429/5xx = retry later.
    return { ok: false, permanent: res.status === 400, error: `Brevo ${res.status}: ${body.slice(0, 200)}` };
}
