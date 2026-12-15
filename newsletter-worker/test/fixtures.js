// Builds a restaurant page shaped like culvers.com's (Next.js __NEXT_DATA__).
export function restaurantPage(entries) {
    const data = { props: { pageProps: { page: { customData: {
        restaurantDetails: { flavors: [] },
        restaurantCalendar: { flavors: entries.map(([date, title]) => ({ onDate: `${date}T00:00:00`, title })) },
    } } } } };
    return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}
