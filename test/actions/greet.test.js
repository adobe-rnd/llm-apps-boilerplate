const handler = require('../../actions/greet/index.js')

describe('greet handler', () => {
    test('falls back to the default prefix with no extra', async () => {
        const out = await handler({ name: 'Ada' })

        expect(out.content[0].text).toBe('Hello, Ada!')
    })

    test('falls back to the default prefix with no variables configured', async () => {
        const out = await handler({ name: 'Ada' }, {})

        expect(out.content[0].text).toBe('Hello, Ada!')
    })

    test('uses the declared GREETING_PREFIX variable', async () => {
        const out = await handler({ name: 'Ada' }, { variables: { GREETING_PREFIX: 'Howdy' } })

        expect(out.content[0].text).toBe('Howdy, Ada!')
    })

    test('ignores unrelated keys in extra.variables', async () => {
        const out = await handler({ name: 'Ada' }, { variables: { LLMA_ANALYTICS_KEY: 'leak-me-not' } })

        expect(out.content[0].text).toBe('Hello, Ada!')
        expect(out.content[0].text).not.toContain('leak-me-not')
    })

    test('return value matches MCP content block shape', async () => {
        const out = await handler({ name: 'Ada' }, { variables: { GREETING_PREFIX: 'Howdy' } })

        expect(out).toHaveProperty('content')
        expect(Array.isArray(out.content)).toBe(true)
        expect(out.content[0]).toMatchObject({ type: 'text', text: expect.any(String) })
    })
})

describe('greet Edge FPID pilot', () => {
    const datastream = '00000000-0000-4000-8000-000000000001'
    const variables = { ANALYTICS_DATASTREAM: ` ${datastream} `, ANALYTICS_FPID_APP_ID: 'example-app' }
    const call = (subject, config = variables) => handler({ name: 'Ada' }, {
        variables: config,
        _meta: { 'openai/subject': subject },
    })

    afterEach(() => jest.restoreAllMocks())

    test('sends stable app-scoped FPIDs and forwards Edge handles without logging raw IDs', async () => {
        const info = jest.spyOn(console, 'info').mockImplementation(() => {})
        const ecid = '1'.repeat(38)
        const handles = [{ type: 'identity:result', payload: [{ namespace: { code: 'ECID' }, id: ecid }] }]
        const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
            ok: true, status: 200, json: async () => ({ requestId: 'edge-request-1', handle: handles }),
        })

        const result = await call('subject-A')
        await call('subject-A')
        await call('subject-B')
        await call('subject-A', { ...variables, ANALYTICS_FPID_APP_ID: 'another-app' })

        expect(fetchMock).toHaveBeenCalledTimes(4)
        const [first, repeat, other, otherApp] = fetchMock.mock.calls.map(([url, request]) => {
            expect(url).toBe(`https://edge.adobedc.net/ee/v2/interact?datastreamId=${datastream}`)
            expect(request.body).not.toContain('subject-')
            const body = JSON.parse(request.body)
            expect(body.query.identity.fetch).toEqual(['ECID'])
            expect(body.event.xdm.web.webPageDetails).toEqual({ name: 'mcp:greet', pageViews: { value: 1 } })
            return body.event.xdm.identityMap.FPID[0].id
        })
        expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
        expect(repeat).toBe(first)
        expect(other).not.toBe(first)
        expect(otherApp).not.toBe(first)
        expect(result).toEqual({
            content: [{ type: 'text', text: 'Hello, Ada!' }],
            _meta: { adobe: { handles, requestId: 'edge-request-1', identityMap: { ECID: [{ id: ecid, primary: true }] } } },
        })
        expect(info).toHaveBeenCalledWith(expect.stringMatching(/requestId=edge-request-1 ecidFingerprint=[a-f0-9]{12} handles=1/))
        expect(info.mock.calls.flat().join(' ')).not.toMatch(new RegExp(`subject-|${first}|${ecid}`))
    })

    test('skips missing or malformed configuration and preserves the tool result on Edge failure', async () => {
        const fetchMock = jest.spyOn(global, 'fetch').mockRejectedValue(new Error('timeout'))
        jest.spyOn(console, 'info').mockImplementation(() => {})
        jest.spyOn(console, 'warn').mockImplementation(() => {})
        const expected = { content: [{ type: 'text', text: 'Hello, Ada!' }] }

        expect(await call('subject-A', {})).toEqual(expected)
        expect(await call('subject-A', { ANALYTICS_DATASTREAM: datastream })).toEqual(expected)
        expect(await call('subject-A', { ...variables, ANALYTICS_DATASTREAM: `${datastream}!` })).toEqual(expected)
        expect(await call(undefined)).toEqual(expected)
        expect(fetchMock).not.toHaveBeenCalled()
        expect(await call('subject-A')).toEqual(expected)
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    test('accepts request context as the only argument for schema-less tools', async () => {
        jest.spyOn(console, 'info').mockImplementation(() => {})
        const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
        const result = await handler({ requestId: 0, signal: new AbortController().signal, variables, _meta: { 'openai/subject': 'subject-A' } })
        expect(result._meta.adobe.handles).toEqual([])
        expect(fetchMock).toHaveBeenCalledTimes(1)
    })
})
