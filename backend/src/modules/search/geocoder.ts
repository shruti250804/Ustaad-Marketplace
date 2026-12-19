import { AppError } from "../../common/errors/app-error";

type Point = { latitude: number; longitude: number; locality: string; normalizedAddress: string };

const known: Record<string, Omit<Point, "normalizedAddress">> = {
  "laxmi nagar": { latitude: 28.6304, longitude: 77.2773, locality: "Laxmi Nagar" },
  "saraswati nagar": { latitude: 28.6609, longitude: 77.1307, locality: "Saraswati Nagar" },
  "connaught place": { latitude: 28.6315, longitude: 77.2167, locality: "Connaught Place" },
  "karol bagh": { latitude: 28.6519, longitude: 77.1909, locality: "Karol Bagh" },
  "rohini": { latitude: 28.7383, longitude: 77.0822, locality: "Rohini" },
  "dwarka": { latitude: 28.5921, longitude: 77.0460, locality: "Dwarka" },
  "ludhiana": { latitude: 30.9010, longitude: 75.8573, locality: "Ludhiana" },
};

export async function geocodeAddress(address: string): Promise<Point> {
  const text = address.trim();
  if (text.length < 5) throw new AppError(400, "Enter a complete address");
  const lower = text.toLowerCase();
  const match = Object.entries(known).find(([name]) => lower.includes(name));
  if (match) return { ...match[1], normalizedAddress: text };
  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", text);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");
    url.searchParams.set("addressdetails", "1");
    const response = await fetch(url, {
      headers: { "user-agent": "UstaadMarketplace/1.0 (development)" },
      signal: AbortSignal.timeout(8000),
    });
    const rows = (await response.json()) as any[];
    if (!response.ok || !rows.length) throw new Error("not found");
    const row = rows[0], a = row.address ?? {};
    return {
      latitude: Number(row.lat), longitude: Number(row.lon),
      locality: a.suburb ?? a.neighbourhood ?? a.city_district ?? a.city ?? a.town ?? "Nearby",
      normalizedAddress: row.display_name ?? text,
    };
  } catch {
    throw new AppError(422, "We could not locate this address. Add locality, city, state and postal code.");
  }
}
