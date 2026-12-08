const searchWebsite = require('../../actions/search-website')

const baseUrl = 'https://author-p12-e34-cmstg.adobeaemcloud.com/adobe/contentAI'
const variables = {
    CONTENT_AI_BASE_URL: baseUrl,
    CONTENT_AI_SOURCE_NAME: 'website',
    CONTENT_AI_API_KEY: 'llm-apps-web',
    CONTENT_AI_CONSUMER: 'test-consumer'
}

afterEach(() => jest.restoreAllMocks())

test('uses generative search on the bound website and returns the answer with usable source links', async () => {
    const answer = 'The website describes its coffee varieties.'
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ query: 'coffee', result: answer, hits: [
        { id: 'doc_1', metadata: { title: 'Coffee', source: 'https://example.com/coffee', description: 'Our coffee.' } },
        { id: 'doc_2' },
        { id: 'javascript:example()' }
    ] }))

    const result = await searchWebsite({ query: ' coffee ', contentSource: 'ignored' }, {
        variables, authInfo: { token: 'caller' }
    })

    expect(fetch).toHaveBeenCalledTimes(1)
    const [url, options] = fetch.mock.calls[0]
    expect(url).toBe(`${baseUrl}/content-sources/gensearch`)
    expect(options.headers['X-Api-Key']).toBe('llm-apps-web')
    expect(options.headers.Authorization).toBeUndefined()
    expect(options.headers['X-Content-AI-Consumer']).toBe('test-consumer')
    expect(options.redirect).toBe('error')
    expect(JSON.parse(options.body)).toEqual({
        contentSource: { name: 'website', type: 'ACQUISITION' },
        query: 'coffee'
    })
    const pages = [{ title: 'Coffee', url: 'https://example.com/coffee', snippet: 'Our coffee.' }]
    expect(result.structuredContent).toEqual({ answer, pages })
    expect(result.content[0].text).toBe(`${answer}\n\nCoffee: https://example.com/coffee`)
})

test('keeps the generated answer when hits only have opaque document IDs', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
        query: 'coffee', result: 'An answer about coffee.', hits: [{ id: 'doc_1' }]
    }))

    const result = await searchWebsite({ query: 'coffee' }, { variables })
    expect(result.isError).toBe(false)
    expect(result.structuredContent).toEqual({ answer: 'An answer about coffee.', pages: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
})

test('does not interpret a malformed generative response as an empty search', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ results: [] }))

    const result = await searchWebsite({ query: 'coffee' }, { variables })
    expect(result.isError).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(1)
})

test('distinguishes a crawl in progress from a completed index with no matches', async () => {
    let state = 'PROCESSING'
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async url => url.endsWith('/runs/latest')
        ? Response.json({ state })
        : Response.json({ query: 'coffee', result: '', hits: [] }))

    const pending = await searchWebsite({ query: 'coffee' }, { variables })
    expect(pending.content[0].text).toMatch(/still being indexed/)
    expect(fetch).toHaveBeenNthCalledWith(2, `${baseUrl}/content-sources/acquisition/website/runs/latest`,
        expect.objectContaining({ headers: expect.objectContaining({ 'X-Api-Key': 'llm-apps-web' }) }))

    state = 'COMPLETED'
    const empty = await searchWebsite({ query: 'coffee' }, { variables })
    expect(empty.content[0].text).toBe('No matching pages found.')
    expect(empty.structuredContent).toEqual({ answer: '', pages: [] })
})

test('rejects invalid input and configuration without making a network request', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {})
    expect((await searchWebsite({ query: ' ' }, { variables })).isError).toBe(true)
    expect((await searchWebsite({ query: 'AI' }, { variables })).isError).toBe(true)
    const unsafe = { ...variables, CONTENT_AI_BASE_URL: `${baseUrl}.example.com` }
    expect((await searchWebsite({ query: 'coffee' }, { variables: unsafe })).isError).toBe(true)
    const missing = { ...variables, CONTENT_AI_API_KEY: undefined }
    expect((await searchWebsite({ query: 'coffee' }, { variables: missing, authInfo: { token: 'caller' } })).isError).toBe(true)
    expect(fetch).not.toHaveBeenCalled()
})

test('converts an upstream failure during the crawl check into an MCP error', async () => {
    jest.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(Response.json({ query: 'coffee', hits: [] }))
        .mockRejectedValueOnce(new Error('network failure'))

    const result = await searchWebsite({ query: 'coffee' }, { variables })
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toMatch(/temporarily unavailable/)
})

test('the bundled runtime loads the handler under the configured search_website tool name', async () => {
    const { createMain } = require('@adobe/llm-apps-runtime')
    const modules = { './search-website/index.js': searchWebsite }
    const moduleContext = key => modules[key]
    moduleContext.keys = () => Object.keys(modules)
    const request = async (actions, method, params) => {
        const { main } = createMain({ moduleContext, actionsConfig: { actions } })
        const response = await main({
            __ow_method: 'post',
            __ow_headers: { 'content-type': 'application/json', accept: 'application/json;q=1.0, text/event-stream;q=0.5' },
            __ow_body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
        })
        return JSON.parse(response.body)
    }

    const actions = [{ name: 'echo', description: 'Echo a message', inputSchema: { type: 'object' } }]
    const unconfigured = await request(actions, 'tools/list', {})
    expect(unconfigured.result.tools.map(tool => tool.name)).toEqual(['echo'])

    actions.push({
        name: 'search_website',
        description: 'Search the website',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
    })
    const configured = await request(actions, 'tools/call', { name: 'search_website', arguments: { query: 'coffee' } })
    expect(configured.result.content[0].text).toBe('Website search is not configured.')
})
