/**
 * Local-development helper: some networks (school / home routers) refuse DNS lookups for
 * hosts such as *.neon.tech, so fetch() fails with "fetch failed" even though the internet works.
 * When the system lookup fails, retry the lookup through public DNS (Google, Cloudflare).
 * Never active on Vercel, whose network resolves normally.
 */
import dns from "node:dns";
import { Agent, setGlobalDispatcher } from "undici";

const g = globalThis as unknown as { __bbDnsFallback?: boolean };

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void;

export function installDnsFallback(): void {
  if (process.env.VERCEL || process.env.BB_DISABLE_DNS_FALLBACK || g.__bbDnsFallback) return;
  g.__bbDnsFallback = true;
  const resolver = new dns.Resolver({ timeout: 4000, tries: 2 });
  resolver.setServers(["8.8.8.8", "1.1.1.1", "8.8.4.4"]);

  const lookup = (host: string, opts: dns.LookupOptions, cb: LookupCb) => {
    dns.lookup(host, opts, (err, address, family) => {
      if (!err) return cb(null, address as string | dns.LookupAddress[], family);
      resolver.resolve4(host, (err2, addrs) => {
        if (err2 || !addrs?.length) return cb(err, address as string, family);
        if (opts?.all) return cb(null, addrs.map((a) => ({ address: a, family: 4 })));
        cb(null, addrs[0], 4);
      });
    });
  };

  setGlobalDispatcher(new Agent({ connect: { lookup: lookup as unknown as never } }));
}
