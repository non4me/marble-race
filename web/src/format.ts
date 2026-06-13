// Display formatting for the integer money/odds units used throughout the API.
// Money is in minor units (1/100 of the currency); odds are in hundredths.

export function formatMoney(minorUnits: number, currency = "PLN"): string {
  return `${(minorUnits / 100).toFixed(2)} ${currency}`;
}

export function formatOdds(hundredths: number): string {
  return (hundredths / 100).toFixed(2);
}
