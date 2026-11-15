// Serverless image proxy so client canvas can crop 16:9 letterboxes & sample dominant colors without CORS taint
export default async function handler(req: any, res: any) {
  try {
    const reqUrl = new URL(req.url || "", "http://localhost");
    const targetUrl = reqUrl.searchParams.get("url");
    if (!targetUrl || !/^https:\/\/i\.ytimg\.com\//i.test(targetUrl)) {
      res.statusCode = 400;
      res.end("Invalid cover URL");
      return;
    }

    const upstream = await fetch(targetUrl);
    if (!upstream.ok) {
      res.statusCode = upstream.status;
      res.end("Upstream thumbnail error");
      return;
    }

    const contentType = upstream.headers.get("content-type") || "image/jpeg";
    const buffer = Buffer.from(await upstream.arrayBuffer());

    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Content-Type", contentType);
    res.statusCode = 200;
    res.end(buffer);
  } catch (err: any) {
    res.statusCode = 500;
    res.end("Proxy error");
  }
}
