import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { parseDocument } from 'htmlparser2';
import { Agent, fetch } from 'undici';
import type { AgentProfileConfig } from '../../shared/protocol.js';

const privateAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) privateAddresses.addSubnet(network, prefix);

function publicIpv4(address: string): boolean {
  return isIP(address) === 4 && !privateAddresses.check(address);
}

const dispatcher = new Agent({
  connect: {
    family: 4,
    lookup(hostname, _options, callback) {
      lookup(hostname, { family: 4, all: true }, (error, addresses) => {
        if (error) return callback(error, '', 4);
        const target = addresses.find(item => publicIpv4(item.address));
        if (!target) return callback(new Error('Research URLs must resolve to a public address.'), '', 4);
        callback(null, target.address, 4);
      });
    },
  },
});

function validateUrl(url: URL) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.port || (isIP(hostname) && !publicIpv4(hostname))) {
    throw new Error('Expected a public HTTP or HTTPS URL.');
  }
}

async function readPage(initial: URL, requestSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(12_000);
  const signal = requestSignal ? AbortSignal.any([timeout, requestSignal]) : timeout;
  let url = initial;
  for (let redirects = 0; redirects <= 4; redirects++) {
    validateUrl(url);
    const response = await fetch(url, {
      dispatcher, signal, redirect: 'manual',
      headers: { accept: 'text/html, text/plain, application/xhtml+xml', 'accept-language': 'en-US,en;q=0.8' },
    });
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get('location');
      await response.body?.cancel();
      if (!next) break;
      url = new URL(next, url);
      continue;
    }
    const mime = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (!response.ok || !response.body || !['text/html', 'application/xhtml+xml', 'text/plain'].includes(mime)) {
      await response.body?.cancel();
      throw new Error(`Research page unavailable or unsupported (HTTP ${response.status}).`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let source = '';
    let bytes = 0;
    try {
      while (bytes < 768 * 1024) {
        const { done, value } = await reader.read();
        if (done) break;
        const rest = 768 * 1024 - bytes;
        source += decoder.decode(value.subarray(0, rest), { stream: true });
        bytes += value.length;
      }
      return { source: source + decoder.decode(), url, mime };
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
  throw new Error('Research page redirected too many times.');
}

type HtmlNode = ReturnType<typeof parseDocument>['children'][number];
type HtmlElement = Extract<HtmlNode, { attribs: unknown }>;
const hiddenTags = new Set(['script', 'style', 'noscript', 'svg', 'nav', 'footer', 'header', 'aside', 'iframe']);
const element = (node: HtmlNode): node is HtmlElement => 'attribs' in node;
const hasClass = (node: HtmlElement, name: string) => node.attribs.class?.split(/\s+/).includes(name);
const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

function* walk(nodes: HtmlNode[], visible = false): Generator<HtmlNode> {
  const stack = [...nodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (visible && element(node) && (hiddenTags.has(node.name) ||
        'hidden' in node.attribs || node.attribs['aria-hidden'] === 'true')) continue;
    yield node;
    if ('children' in node) {
      for (let index = node.children.length - 1; index >= 0; index--) stack.push(node.children[index]);
    }
  }
}

function find(nodes: HtmlNode[], predicate: (node: HtmlElement) => boolean): HtmlElement | undefined {
  for (const node of walk(nodes)) if (element(node) && predicate(node)) return node;
}

function text(node?: HtmlNode) {
  const parts: string[] = [];
  if (node) for (const part of walk([node], true)) if (part.type === 'text') parts.push(part.data);
  return clean(parts.join(' '));
}

async function search(query: string, signal?: AbortSignal) {
  const page = await readPage(new URL(`https://www.bing.com/search?${new URLSearchParams({ q: query })}`), signal);
  const document = parseDocument(page.source);
  const results: { title: string; url: string; snippet: string }[] = [];
  for (const result of walk(document.children)) {
    if (!element(result) || !hasClass(result, 'b_algo')) continue;
    const heading = find(result.children, node => node.name === 'h2');
    const link = heading && find(heading.children, node => node.name === 'a');
    if (!link?.attribs.href) continue;
    try {
      let target = new URL(link.attribs.href, page.url);
      if (target.hostname === page.url.hostname && target.pathname === '/ck/a') {
        const redirect = target.searchParams.get('u');
        if (!redirect?.startsWith('a1')) continue;
        target = new URL(Buffer.from(redirect.slice(2), 'base64url').toString('utf8'));
      }
      validateUrl(target);
      results.push({ title: text(link).slice(0, 250), url: target.href,
        snippet: text(find(result.children, node => node.name === 'p')).slice(0, 500) });
      if (results.length === 8) break;
    } catch {
      continue;
    }
  }
  return { url: page.url.href, results };
}

export async function webResearch(agent: Pick<AgentProfileConfig, 'role' | 'handle'>,
  queryOrUrl: string, signal?: AbortSignal) {
  if (agent.role !== 'research' || agent.handle !== '@research') throw new Error('This tool is restricted to @research.');
  const query = queryOrUrl.trim();
  if (!query || query.length > 2048) throw new Error('Invalid research query or URL.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return search(query, signal);
  const page = await readPage(new URL(query), signal);
  if (page.mime === 'text/plain') return { url: page.url.href, text: clean(page.source).slice(0, 12_000) };
  const { children } = parseDocument(page.source);
  const main = find(children, node => node.name === 'main' || node.name === 'article' || node.attribs.role === 'main');
  return { url: page.url.href, title: text(find(children, node => node.name === 'title')),
    text: text(main ?? find(children, node => node.name === 'body')).slice(0, 12_000) };
}
