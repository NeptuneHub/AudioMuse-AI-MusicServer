import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import TextSongSearch from './TextSongSearch.jsx'
import * as api from '../api'

vi.mock('../api')
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const SONGS = [{ id: 'a', title: 'Song 1' }]
let page, root, navigate, memory

const button = name => [...page.querySelectorAll('button')].find(({ textContent, ariaLabel }) => textContent.trim() === name || ariaLabel === name)
const click = name => act(async () => button(name).click())
const change = (element, value) => act(async () => {
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')
    set.call(element, value)
    element.dispatchEvent(new Event(element.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
})
const show = () => act(async () => {
    root = createRoot(page)
    root.render(<TextSongSearch onNavigate={navigate} memory={memory} />)
})

beforeEach(() => {
    page = document.body.appendChild(document.createElement('div'))
    navigate = vi.fn()
    memory = {}
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    api.getClapTopQueries.mockResolvedValue({ ready: true, queries: ['slow piano'] })
    api.getSearchConcepts.mockResolvedValue({
        categories: [{ category: 'genre', label: 'Genre', terms: [{ term: 'techno' }, { term: 'jazz' }, { term: 'funk' }] }],
        steps: [1, 2, 3, 5, 10], start: 3, max: 2,
    })
    api.getLyricsThemes.mockResolvedValue({ AXIS_1_SETTING: { labels: { URBAN_NIGHT: 'City after dark' } }, AXIS_2_SOCIAL_DYNAMIC: { labels: { ALONE: 'One person' } } })
})

afterEach(async () => {
    await act(async () => root.unmount())
    page.remove()
})

test('concepts are added, changed, removed and sent with the search', async () => {
    api.clapSearch.mockResolvedValue({ songs: SONGS, warnings: ['One concept was skipped.'] })
    await show()
    expect(button('Search').disabled).toBe(true)
    await change(page.querySelector('input[type=text]'), '  piano ')
    await click('Add a concept')
    await click('techno')
    await click('jazz')
    expect(button('funk').disabled).toBe(true)
    await click('Remove jazz')
    await click('Less')
    await change(page.querySelector('input[type=range]'), '4')
    await click('Only')
    await click('Search')
    expect(api.clapSearch).toHaveBeenCalledWith('piano', { vocalMode: 'instrumental_only', steering: [{ term: 'techno', direction: 'less', weight: 10 }] })
    expect(navigate).toHaveBeenCalledWith({ page: 'songs', title: 'Text Search: "piano"', filter: { preloadedSongs: SONGS, arrange: true, note: 'One concept was skipped.' } })
})

test('the form is still filled after going back', async () => {
    await show()
    await change(page.querySelector('input[type=text]'), 'piano')
    await click('Exclude')
    await act(async () => root.unmount())
    await show()
    expect(page.querySelector('input[type=text]').value).toBe('piano')
    expect(button('Exclude').getAttribute('aria-pressed')).toBe('true')
})

test('lyrics themes need one choice and "Any" takes it away', async () => {
    api.lyricsThemeSearch.mockResolvedValue({ songs: SONGS })
    await show()
    await click('Lyrics Themes')
    const [setting, social] = page.querySelectorAll('select')
    expect(page.textContent).toContain('Social dynamic')
    expect(button('Only')).toBeUndefined()
    expect(button('Search').disabled).toBe(true)
    await change(setting, 'URBAN_NIGHT')
    await change(social, 'ALONE')
    expect(page.textContent).toContain('City after dark')
    await change(social, '')
    await click('Search')
    expect(api.lyricsThemeSearch).toHaveBeenCalledWith({ AXIS_1_SETTING: 'URBAN_NIGHT' })
    expect(navigate.mock.calls[0][0].title).toBe('Lyrics Themes: Urban night')
})

test('an empty or failed search stays on the page and says why', async () => {
    api.semanticSearch.mockResolvedValueOnce({ songs: [] }).mockRejectedValueOnce(new Error('Lyrics are not analyzed yet'))
    await show()
    await click('Semantic Text Search')
    await change(page.querySelector('input[type=text]'), 'love')
    await click('Search')
    expect(page.querySelector('[role=alert]').textContent).toBe('No songs found for this search.')
    await click('Search')
    expect(page.querySelector('[role=alert]').textContent).toBe('Lyrics are not analyzed yet')
    expect(navigate).not.toHaveBeenCalled()
})

test('the page works when the server has no concepts', async () => {
    api.getSearchConcepts.mockRejectedValue(new Error('Not found'))
    api.clapSearch.mockResolvedValue({ songs: SONGS })
    await show()
    expect(button('Add a concept')).toBeUndefined()
    await click('slow piano')
    expect(api.clapSearch).toHaveBeenCalledWith('slow piano', { vocalMode: 'mixed', steering: [] })
})
