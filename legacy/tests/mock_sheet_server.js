/* Try the Google Sheet version locally, without Google.
   node tests/mock_sheet_server.js [apiPort=8791] [sitePort=8792] [adminPassword=testpass1]
   - http://localhost:<apiPort>/exec runs apps-script/Code.gs on in-memory stand-ins for Google's services,
     answering the way an Apps Script web app does (POST -> 302 redirect -> JSON).
   - http://localhost:<sitePort>/ serves docs/ with config.js switched to backend "sheets". */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { loadBackend } = require("./apps_script_mock.js");

const [apiPort = 8791, sitePort = 8792, password = "testpass1"] = process.argv.slice(2);
const B = loadBackend();
B.props.ADMIN_PASSWORD = password;
const pending = new Map();
let seq = 0;

http.createServer((req, res) => {
  const cors = { "Access-Control-Allow-Origin": "*" };
  if (req.method === "POST" && req.url === "/exec") {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      const id = String(++seq);
      pending.set(id, B.ctx.doPost({ postData: { contents: body } }).getContent());
      res.writeHead(302, { ...cors, Location: `http://localhost:${apiPort}/echo?id=${id}` });
      res.end();
    });
    return;
  }
  if (req.method === "GET" && req.url.startsWith("/echo?id=")) {
    const id = req.url.split("=")[1], out = pending.get(id);
    pending.delete(id);
    res.writeHead(out ? 200 : 404, { ...cors, "Content-Type": "application/json" });
    res.end(out || "{}");
    return;
  }
  res.writeHead(404, cors); res.end();
}).listen(Number(apiPort));

const DOCS = path.join(__dirname, "..", "docs");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml" };
http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split("?")[0]);
  if (url === "/js/config.js") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    res.end(`window.BFD_CONFIG = { backend: "sheets", sheetUrl: "http://localhost:${apiPort}/exec", defaultYear: 2027 };`);
    return;
  }
  const file = path.normalize(path.join(DOCS, url === "/" ? "index.html" : url));
  if (!file.startsWith(DOCS) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}).listen(Number(sitePort));

console.log(`sheet API http://localhost:${apiPort}/exec  site http://localhost:${sitePort}/  admin password: ${password}`);
