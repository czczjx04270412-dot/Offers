import { lookup } from 'node:dns/promises'
import { isIP, BlockList } from 'node:net'
import http from 'node:http'
import https from 'node:https'

const blocked = new BlockList()
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10],
  ['192.0.0.0', 24], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(address, prefix)
blocked.addSubnet('::', 128, 'ipv6')
blocked.addSubnet('::1', 128, 'ipv6')
blocked.addSubnet('fc00::', 7, 'ipv6')
blocked.addSubnet('fe80::', 10, 'ipv6')
blocked.addSubnet('ff00::', 8, 'ipv6')

export function isPublicAddress(address: string) {
  const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPublicAddress(mapped[1])
  const family = isIP(address)
  return family > 0 && !blocked.check(address, family === 6 ? 'ipv6' : 'ipv4') && !address.toLowerCase().startsWith('::ffff:')
}

export async function fetchPublicPage(input: string, redirects = 0): Promise<{ html: string; type: string }> {
  const url = new URL(input)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
    (url.port && url.port !== (url.protocol === 'https:' ? '443' : '80')) || redirects > 3) throw new Error('仅支持公共网页链接')
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await lookup(hostname, { all: true })
  if (!addresses.length || addresses.some(entry => !isPublicAddress(entry.address))) throw new Error('无法读取本机或私有网络地址')
  const address = addresses[0]
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).get(url, {
      headers: { 'User-Agent': 'KNOWVIA-Learning/0.1', Accept: 'text/html,application/xhtml+xml' },
      // Pin the validated DNS result for this request and revalidate redirects.
      lookup: (_name, options, callback) => {
        if (options.all) callback(null, [address] as never)
        else callback(null, address.address, address.family)
      },
      timeout: 10_000,
    }, response => {
      if (response.statusCode && [301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        response.resume()
        fetchPublicPage(new URL(response.headers.location, url).href, redirects + 1).then(resolve, reject)
        return
      }
      const type = response.headers['content-type'] || ''
      if (response.statusCode !== 200 || !/text\/html|application\/xhtml\+xml/.test(type)) {
        response.resume(); reject(new Error('链接未返回可读取的网页')); return
      }
      const chunks: Buffer[] = []
      let size = 0
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > 2_000_000) { response.destroy(); reject(new Error('网页内容过大')); return }
        chunks.push(chunk)
      })
      response.on('error', reject)
      response.on('end', () => resolve({ html: Buffer.concat(chunks).toString('utf8'), type }))
    })
    request.on('timeout', () => request.destroy(new Error('网页读取超时')))
    request.on('error', reject)
  })
}
