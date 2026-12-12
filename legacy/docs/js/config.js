/* Site settings. Change these, not the code. */
window.BFD_CONFIG = {
  // Where the data lives:
  //   "local"  = demo: data stays in each person's own browser, nothing is shared.
  //   "sheets" = the department's Google Sheet (see apps-script/SETUP.md). Put the sheet's
  //              web app address (ends in /exec) in sheetUrl.
  backend: "sheets",
  sheetUrl: "https://script.google.com/macros/s/AKfycbwYAU-yDDBwpjfS9ZKuHwJ92DYLr5txFisbX9ogJW4vhyGFHT8EfGKjz1VNaFv_JGym/exec",
  // Demo admin passcode (demo mode only). NOT real security: anyone can read it in this file.
  // In Google Sheet mode the admin password is kept in the sheet's Apps Script instead.
  adminPasscode: "demo",
  defaultYear: 2027,
};
