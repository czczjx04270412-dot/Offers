import { lookup } from 'node:dns'
import { Agent } from 'node:https'
import { isIP } from 'node:net'
import { fetch as sdkFetch } from 'openai/_shims/index'
import type { Fetch } from 'openai/core'
import { isPublicAddress } from '../tools/publicPage'

function publicRelayAddress(address: string) {
  return isPublicAddress(address) && (isIP(address) === 4 || /^[23]/i.test(address))
}

export function relayBaseUrl(input: string) {
  const url = URL.parse(input)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return
  const hostname = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(hostname) ? !publicRelayAddress(hostname) : !hostname.includes('.') || /\.(?:local|localhost|internal)$/.test(hostname)) return
  return `${url.origin}${url.pathname}`.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, '')
}

const fetchWithoutRedirects: Fetch = (url, options) => sdkFetch(url, { ...options, redirect: 'error' })

export const relayTransport = {
  httpAgent: new Agent({
    keepAlive: false,
    lookup(hostname, options, callback) {
      lookup(hostname, { all: true, family: options.family }, (error, addresses) => {
        if (error || !addresses.length || !addresses.every(({ address }) => publicRelayAddress(address))) {
          callback(error ?? Object.assign(new Error('中转地址必须是公网 HTTPS 地址'), { code: 'EACCES' }), '', 0)
          return
        }
        if (options.all) callback(null, addresses)
        else callback(null, addresses[0].address, addresses[0].family)
      })
    },
  }),
  fetch: fetchWithoutRedirects,
}

export function fetchRelayCatalog(url: string, options: Parameters<Fetch>[1]) {
  // The Node SDK uses node-fetch, which accepts an HTTPS agent and a body size limit.
  const request = { ...options, agent: relayTransport.httpAgent, size: 1024 * 1024 }
  return relayTransport.fetch(url, request)
}
