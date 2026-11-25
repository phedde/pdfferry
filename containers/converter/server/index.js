// P0 stub. The real converter server is built in P1.
import http from "node:http";
const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.method === "GET" && req.url === "/health") return res.end(JSON.stringify({ ok: true, calibre: "stub" }));
  res.statusCode = 501;
  res.end(JSON.stringify({ code: "INTERNAL" }));
});
server.listen(8080);
