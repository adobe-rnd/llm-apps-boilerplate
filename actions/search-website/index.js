/** Headless search_website handler for the LLM Apps MCP runtime. */

const CONTENT_AI_BASE = /^https:\/\/author-p[0-9]+-e[0-9]+(?:-cmstg)?\.adobeaemcloud\.com\/adobe\/contentAI$/
const RESULT_LIMIT = 5

module.exports = async function searchWebsite (args, extra) {
    const query = typeof args?.query === 'string' ? args.query.trim() : ''
    if (query.length < 3 || query.length > 500) {
        return reply('Enter a search query between 3 and 500 characters.', true)
    }

    const variables = extra?.variables || {}
    const baseUrl = variables.CONTENT_AI_BASE_URL
    const source = variables.CONTENT_AI_SOURCE_NAME
    const apiKey = variables.CONTENT_AI_API_KEY
    if (typeof baseUrl !== 'string' || baseUrl !== baseUrl.trim() || !CONTENT_AI_BASE.test(baseUrl)
        || typeof source !== 'string' || !source.trim() || typeof apiKey !== 'string' || !apiKey.trim()) {
        return reply('Website search is not configured.', true)
    }

    const headers = { Accept: 'application/json', 'X-Api-Key': apiKey }
    if (variables.CONTENT_AI_CONSUMER) {
        headers['X-Content-AI-Consumer'] = variables.CONTENT_AI_CONSUMER
    }

    try {
        const options = { headers, redirect: 'error', signal: AbortSignal.timeout(30000) }
        const response = await fetch(`${baseUrl}/content-sources/gensearch`, {
            ...options,
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contentSource: { name: source, type: 'ACQUISITION' },
                query
            })
        })
        if (!response.ok) return reply('Website search is temporarily unavailable.', true)
        const data = await response.json()
        const { result = '', hits = [] } = data ?? {}
        if (typeof data?.query !== 'string' || typeof result !== 'string' || !Array.isArray(hits)) {
            return reply('Website search returned an invalid response.', true)
        }

        const answer = result.trim()
        if (!answer && hits.length === 0) return await emptyResult(baseUrl, source, options)

        const pages = hits.slice(0, RESULT_LIMIT).flatMap(hit => {
            const metadata = hit?.metadata
            const url = [metadata?.source, metadata?.url, hit?.id].find(isWebUrl)
            if (!url) return []
            return [{
                title: typeof metadata?.title === 'string' ? metadata.title.slice(0, 200) : url,
                url,
                snippet: typeof metadata?.description === 'string' ? metadata.description.slice(0, 500) : ''
            }]
        })
        if (!answer && !pages.length) return reply('Website search could not generate an answer.')
        const text = [answer, ...pages.map(({ title, url }) => `${title}: ${url}`)].filter(Boolean).join('\n\n')
        return { ...reply(text), structuredContent: { answer, pages } }
    } catch {
        return reply('Website search is temporarily unavailable.', true)
    }
}

function isWebUrl (value) {
    if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false
    const url = URL.parse(value)
    return Boolean(url?.hostname && !url.username && !url.password)
}

async function emptyResult (baseUrl, source, options) {
    // A healthy index can also return no hits; check the crawl before reporting indexing.
    const run = await fetch(`${baseUrl}/content-sources/acquisition/${encodeURIComponent(source)}/runs/latest`, options)
    if (run.status === 204) return reply('This website is not searchable yet. Try again shortly.')
    if (!run.ok) return reply('Website search is temporarily unavailable.', true)
    const { state } = await run.json()
    if (state === 'QUEUED' || state === 'PROCESSING') {
        return reply('This website is still being indexed. Try again shortly.')
    }
    if (state === 'COMPLETED' || state === 'COMPLETED_WITH_ERRORS') {
        return { ...reply('No matching pages found.'), structuredContent: { answer: '', pages: [] } }
    }
    return reply('Website indexing did not complete successfully.', true)
}

function reply (text, isError = false) {
    return { content: [{ type: 'text', text }], isError }
}
