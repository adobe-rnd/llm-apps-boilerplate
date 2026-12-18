const { createHash } = require('node:crypto')

const DATASTREAM_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

async function recordPageView (action, extra) {
    const variables = extra?.variables
    const configuredDatastream = variables?.ANALYTICS_DATASTREAM
    if (configuredDatastream === undefined) return

    const datastream = typeof configuredDatastream === 'string' ? configuredDatastream.trim() : ''
    const appId = variables.ANALYTICS_FPID_APP_ID
    if (!DATASTREAM_ID.test(datastream) || typeof appId !== 'string' || !appId.trim()) {
        console.info('[fpid pilot] skipped: invalid datastream or missing app ID')
        return
    }

    const subject = extra?._meta?.['openai/subject']
    if (typeof subject !== 'string' || !subject.trim() || subject.length > 200) {
        console.info('[fpid pilot] skipped: missing or invalid ChatGPT subject')
        return
    }

    // shortcut: this demo uses a reproducible app-scoped hash; use HMAC when secrets are available.
    const bytes = createHash('sha256').update(JSON.stringify([appId.trim(), 'chatgpt', subject])).digest()
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = bytes.toString('hex', 0, 16)
    const fpid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`

    try {
        const response = await fetch(`https://edge.adobedc.net/ee/v2/interact?datastreamId=${datastream}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal: AbortSignal.timeout(1500),
            body: JSON.stringify({
                event: { xdm: {
                    eventType: 'mcp.tool_call',
                    timestamp: new Date().toISOString(),
                    identityMap: { FPID: [{ id: fpid, primary: true }] },
                    web: { webPageDetails: { name: `mcp:${action}`, pageViews: { value: 1 } } },
                } },
                query: { identity: { fetch: ['ECID'] } },
            }),
        })
        if (!response.ok) {
            console.warn(`[fpid pilot] Edge returned HTTP ${response.status}`)
            return
        }

        const body = await response.json()
        const handles = Array.isArray(body?.handle) ? body.handle : []
        const ecid = handles
            .filter(handle => handle?.type === 'identity:result' && Array.isArray(handle.payload))
            .flatMap(handle => handle.payload)
            .find(entry => entry?.namespace?.code === 'ECID' && typeof entry.id === 'string' && /^\d{38}$/.test(entry.id))?.id
        const requestId = typeof body?.requestId === 'string' && /^[\w-]{1,100}$/.test(body.requestId)
            ? body.requestId : undefined
        const fingerprint = ecid ? createHash('sha256').update(ecid).digest('hex').slice(0, 12) : 'missing'
        const errors = Array.isArray(body?.errors) ? body.errors.length : 0
        console.info(`[fpid pilot] Edge HTTP ${response.status} requestId=${requestId ?? 'unavailable'} ecidFingerprint=${fingerprint} handles=${handles.length} errors=${errors}`)
        return {
            handles,
            ...(requestId ? { requestId } : {}),
            ...(ecid ? { identityMap: { ECID: [{ id: ecid, primary: true }] } } : {}),
        }
    } catch {
        console.warn('[fpid pilot] Edge request or response parsing failed')
    }
}

module.exports = { recordPageView }
