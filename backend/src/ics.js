// Minimal iCalendar (RFC 5545) writer for the flavor calendar feed.

import { closedMessage } from "@culversfod/core";

const encoder = new TextEncoder();

// "Culver's closed", "Culver's closed: Merry Christmas!", "Culver's: Restaurant Coming Soon!"
function closedSummary(f) {
    const message = closedMessage(f);
    return message === "Closed" ? "Culver's closed"
        : message.startsWith("Closed: ") ? `Culver's closed: ${message.slice(8)}`
        : `Culver's: ${message}`;
}

function escapeText(s) {
    return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

// Lines longer than 75 octets continue on the next line after a space,
// without splitting a multi-byte character.
function fold(line) {
    if (encoder.encode(line).length <= 75) return line;
    const parts = [];
    let current = "", size = 0;
    for (const ch of line) {
        const n = encoder.encode(ch).length;
        if (size + n > (parts.length ? 74 : 75)) {
            parts.push(current);
            current = "";
            size = 0;
        }
        current += ch;
        size += n;
    }
    parts.push(current);
    return parts.join("\r\n ");
}

const compactDate = date => date.replace(/-/g, "");

function nextDay(date) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
}

// restaurant: parsed restaurant; flavors: entries to include.
export function flavorCalendar(restaurant, flavors, { name, now = new Date() } = {}) {
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//CulversFOD//Flavor of the Day//EN",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        `X-WR-CALNAME:${escapeText(name || `Culver's FOD – ${restaurant.name}`)}`,
        "X-WR-CALDESC:Flavor of the Day calendar. Unofficial fan project\\, not affiliated with Culver's.",
        "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
        "X-PUBLISHED-TTL:PT6H",
    ];
    const location = [restaurant.address?.street, restaurant.address?.city, restaurant.address?.state, restaurant.address?.zip]
        .filter(Boolean).join(", ");

    for (const f of flavors) {
        const summary = f.closed ? closedSummary(f) : `🍦 ${f.name}`;
        const description = [f.closed ? null : f.description, restaurant.url].filter(Boolean).join("\n\n");
        lines.push(
            "BEGIN:VEVENT",
            // Stable per restaurant and day, so a changed flavor updates the event in place.
            `UID:${f.date}-${restaurant.slug}@culversfod`,
            `DTSTAMP:${stamp}`,
            `DTSTART;VALUE=DATE:${compactDate(f.date)}`,
            `DTEND;VALUE=DATE:${compactDate(nextDay(f.date))}`,
            `SUMMARY:${escapeText(summary)}`,
            "TRANSP:TRANSPARENT",
        );
        if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
        if (location) lines.push(`LOCATION:${escapeText(location)}`);
        if (restaurant.url) lines.push(`URL:${restaurant.url}`);
        if (f.image) lines.push(`ATTACH;FMTTYPE=image/png:${f.image}`);
        lines.push("END:VEVENT");
    }
    lines.push("END:VCALENDAR");
    return lines.map(fold).join("\r\n") + "\r\n";
}
