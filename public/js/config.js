/* Site settings. Change these, not the code. */
window.BFD_CONFIG = {
  // Where the data lives:
  //   "local"  = demo: data stays in each person's own browser, nothing is shared.
  //   "sheets" = the department's Google Sheet (see apps-script/SETUP.md). Put the sheet's
  //              web app address (ends in /exec) in sheetUrl.
  //   "stationinsight" = Station Insight: sign in with your Station Insight account; the roster
  //              is the department's one Station Insight roster (js/store-stationinsight.js).
  backend: "stationinsight",
  sheetUrl: "https://script.google.com/macros/s/AKfycbwYAU-yDDBwpjfS9ZKuHwJ92DYLr5txFisbX9ogJW4vhyGFHT8EfGKjz1VNaFv_JGym/exec",
  // Demo admin passcode (demo mode only). NOT real security: anyone can read it in this file.
  // In Google Sheet mode the admin password is kept in the sheet's Apps Script instead.
  adminPasscode: "demo",
  defaultYear: 2027,
};
