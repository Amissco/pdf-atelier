// Formats de date (identiques à l'appli de bureau).
export const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août",
  "septembre", "octobre", "novembre", "décembre"];

const pad = (n) => String(n).padStart(2, "0");

export function longDate(d) {
  const day = d.getDate() === 1 ? "1er" : String(d.getDate());
  return `${day} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export const DATE_FORMATS = [
  ["Chiffres", (d) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`],
  ["En toutes lettres", (d) => longDate(d)],
  ["« Le … »", (d) => `Le ${longDate(d)}`],
  ["Ville, le …", (d, c) => `${c || "Ville"}, le ${longDate(d)}`],
  ["Fait à ville, le …", (d, c) => `Fait à ${c || "Ville"}, le ${longDate(d)}`],
  ["Chiffres avec tirets", (d) => `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}`],
];
export const CITY_FORMATS = new Set([3, 4]);

export function formatDate(index, d, city = "") {
  const i = index >= 0 && index < DATE_FORMATS.length ? index : 0;
  return DATE_FORMATS[i][1](d, city.trim());
}
