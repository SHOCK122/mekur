import { execFileSync } from "node:child_process";
import dns from "node:dns";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { RequestListener } from "node:http";
import https from "node:https";
import net, { type AddressInfo, type LookupFunction } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { isPublicAddress, isPushEndpoint, lookupPublic, sendPushRequest } from "../src/lib/pushEndpoint.js";

type Addresses = { address: string; family: number }[];

/** Makes every name resolve to these addresses. */
function resolveTo(addresses: Addresses) {
  return vi
    .spyOn(dns, "lookup")
    .mockImplementation(((_name: string, _options: unknown, callback: (e: null, a: Addresses) => void) =>
      process.nextTick(callback, null, addresses)) as unknown as typeof dns.lookup);
}

afterEach(() => vi.restoreAllMocks());

describe("isPublicAddress", () => {
  it.each([
    "8.8.8.8",
    "100.63.255.255",
    "100.128.0.1",
    "172.15.255.255",
    "172.32.0.1",
    "2606:4700:4700::1111",
    "2a00:1450:4009:81f::200e",
  ])("accepts %s", (address) => expect(isPublicAddress(address)).toBe(true));

  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.127.255.255",
    "127.0.0.1",
    "169.254.1.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.2.1",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:10.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "2001::1",
    "2001:db8::1",
    "2002:a00:1::1",
    "not an address",
  ])("refuses %s", (address) => expect(isPublicAddress(address)).toBe(false));
});

describe("isPushEndpoint", () => {
  it.each([
    "https://push.example.com/abc?token=1",
    "https://push.example.com:443/abc",
    "https://8.8.8.8/abc",
    "https://[2606:4700:4700::1111]/abc",
  ])("accepts %s", (endpoint) => expect(isPushEndpoint(endpoint)).toBe(true));

  it.each([
    "",
    "nope",
    "http://push.example.com/abc",
    "http://push.example.com:443/abc",
    "ftp://push.example.com/abc",
    "https://push.example.com:8443/abc",
    "https://push.example.com:80/abc",
    "https://user@push.example.com/abc",
    "https://:pw@push.example.com/abc",
    "https://127.0.0.1/abc",
    "https://127.1/abc",
    "https://2130706433/abc",
    "https://0x7f000001/abc",
    "https://[::1]/abc",
    "https://[::ffff:10.0.0.1]/abc",
  ])("refuses %s", (endpoint) => expect(isPushEndpoint(endpoint)).toBe(false));
});

describe("lookupPublic", () => {
  const lookup = (all: boolean) =>
    new Promise((resolve, reject) =>
      lookupPublic("push.example.com", { all }, (err, address) => (err ? reject(err) : resolve(address)))
    );
  const usable = { address: "8.8.8.8", family: 4 };

  it("keeps only public addresses, in both of Node's calling styles", async () => {
    resolveTo([{ address: "10.0.0.1", family: 4 }, usable, { address: "::1", family: 6 }]);
    expect(await lookup(true)).toEqual([usable]);
    expect(await lookup(false)).toBe("8.8.8.8");
  });

  it("fails when no address is left", async () => {
    resolveTo([{ address: "10.0.0.1", family: 4 }]);
    await expect(lookup(true)).rejects.toThrow("No usable address");
  });
});

describe("sendPushRequest", () => {
  let dir: string;
  let ca: Buffer;
  let key: Buffer;
  const closers: (() => void)[] = [];

  // Test servers listen on this machine, so tests that should reach one
  // supply their own lookup.
  const toLocal: LookupFunction = (_name, options, callback) =>
    options.all ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : callback(null, "127.0.0.1", 4);

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "push-test-"));
    const [keyFile, certFile] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
    execFileSync(
      "openssl",
      ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2",
        "-subj", "/CN=push.test", "-addext", "subjectAltName=DNS:push.test", "-keyout", keyFile, "-out", certFile],
      { stdio: "ignore" }
    );
    ca = readFileSync(certFile);
    key = readFileSync(keyFile);
  });
  afterEach(() => closers.splice(0).forEach((close) => close()));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function serve(handler: RequestListener) {
    const server = https.createServer({ key, cert: ca }, handler);
    const connected = vi.fn();
    server.on("connection", connected);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    return { url: `https://push.test:${(server.address() as AddressInfo).port}/device`, connected };
  }
  const request = (endpoint: string) => ({
    endpoint,
    method: "POST",
    headers: { TTL: "60" },
    body: Buffer.from("payload"),
  });

  it("sends the method, headers and body, and returns the status", async () => {
    const received: unknown[] = [];
    const { url } = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        received.push(req.method, req.url, req.headers.ttl, Buffer.concat(chunks).toString());
        res.writeHead(201).end();
      });
    });
    expect(await sendPushRequest(request(url), { lookup: toLocal, ca })).toBe(201);
    expect(received).toEqual(["POST", "/device", "60", "payload"]);
  });

  it("doesn't follow redirects", async () => {
    const { url, connected } = await serve((_req, res) => res.writeHead(307, { Location: "/other" }).end());
    expect(await sendPushRequest(request(url), { lookup: toLocal, ca })).toBe(307);
    expect(connected).toHaveBeenCalledTimes(1);
  });

  it("makes no connection when the name has no public address", async () => {
    const { url, connected } = await serve((_req, res) => res.writeHead(201).end());
    resolveTo([{ address: "127.0.0.1", family: 4 }]);
    await expect(sendPushRequest(request(url), { ca })).rejects.toThrow("No usable address");
    expect(connected).not.toHaveBeenCalled();
  });

  it("stops at the time limit when the server never answers", async () => {
    const { url } = await serve(() => {});
    const start = Date.now();
    await expect(sendPushRequest(request(url), { lookup: toLocal, ca, timeoutMs: 300 })).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  it("stops at the time limit when the connection stays busy but never completes", async () => {
    // Bytes keep arriving, so a limit on idle time alone would never trigger.
    const server = net.createServer((socket) => {
      socket.on("error", () => {});
      socket.write(Buffer.from([0x16, 0x03, 0x03, 0x40, 0x00]));
      const timer = setInterval(() => socket.write(Buffer.from([0x02])), 50);
      socket.on("close", () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => server.close());
    const { port } = server.address() as AddressInfo;
    const start = Date.now();
    await expect(
      sendPushRequest(request(`https://push.test:${port}/x`), { lookup: toLocal, timeoutMs: 300 })
    ).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  it("stops at the time limit when the name never resolves", async () => {
    await expect(
      sendPushRequest(request("https://push.test/x"), { lookup: () => {}, timeoutMs: 300 })
    ).rejects.toThrow();
  });
});
