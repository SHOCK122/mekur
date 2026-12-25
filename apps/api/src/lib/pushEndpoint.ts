import dns from "node:dns";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

/** Real endpoints are a few hundred characters; keys are 87 and 22. */
export const MAX_ENDPOINT_LENGTH = 2048;
export const MAX_KEY_LENGTH = 128;

/** Covers the whole request: name lookup, connection and response. */
export const PUSH_TIMEOUT_MS = 5_000;

function subnets(family: "ipv4" | "ipv6", ranges: [string, number][]): BlockList {
  const list = new BlockList();
  for (const [network, prefix] of ranges) list.addSubnet(network, prefix, family);
  return list;
}

// From IANA's special-purpose address registries.
const specialIpv4 = subnets("ipv4", [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]);
// Public IPv6 is allocated from one block, so everything outside it is out,
// including IPv4-mapped addresses.
const globalIpv6 = subnets("ipv6", [["2000::", 3]]);
const specialIpv6 = subnets("ipv6", [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]);

/** Whether an IP address is an ordinary public one. */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !specialIpv4.check(address, "ipv4");
    case 6:
      return globalIpv6.check(address, "ipv6") && !specialIpv6.check(address, "ipv6");
    default:
      return false;
  }
}

/**
 * Whether a push service endpoint has the form we accept: https on the
 * standard port, no credentials, and a public address if the host is an IP
 * address. Deliberately not a list of known push services, which would
 * break less common browsers and self-hosted services.
 */
export function isPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > MAX_ENDPOINT_LENGTH || !URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.protocol !== "https:" || url.port !== "" || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return isIP(host) === 0 || isPublicAddress(host);
}

/** dns.lookup, keeping only public addresses. Runs as part of connecting,
 * so the addresses checked are the ones used. */
export const lookupPublic: LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const usable = addresses.filter(({ address }) => isPublicAddress(address));
    const first = usable[0];
    if (!first) return callback(new Error("No usable address for push service"), "", 0);
    if (options.all) return callback(null, usable);
    callback(null, first.address, first.family);
  });
};

export interface PushRequest {
  endpoint: string;
  method: string;
  headers: https.RequestOptions["headers"];
  body: Buffer | null;
}

/**
 * Sends a prepared push request and resolves with the status code. Used
 * instead of web-push's own sender, whose timeout only covers idle time and
 * which reads the whole response; only the status matters here. Callers
 * check the endpoint with `isPushEndpoint` first, because Node skips
 * `lookup` when the host is an IP address.
 */
export function sendPushRequest(
  request: PushRequest,
  options: { timeoutMs?: number; lookup?: LookupFunction; ca?: string | Buffer } = {}
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      request.endpoint,
      {
        method: request.method,
        headers: request.headers,
        lookup: options.lookup ?? lookupPublic,
        ca: options.ca,
        // A fresh connection each time, so the lookup always runs.
        agent: false,
        signal: AbortSignal.timeout(options.timeoutMs ?? PUSH_TIMEOUT_MS),
      },
      (response) => {
        resolve(response.statusCode ?? 0);
        response.destroy();
      }
    );
    req.on("error", reject);
    req.end(request.body ?? undefined);
  });
}
