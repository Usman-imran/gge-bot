if (require('node:worker_threads').isMainThread)
    return module.exports = {
        hidden: true
    }

const { sendXT, waitForResult } = require("../../ggeBot.js")
const units = require("../../items/units.json")

//Attack presets saved in the game ("gas", read like the client's
//FightPresetData / FightPresetVO). S = slot, SN = name (missing when never
//renamed), A = one wave as text: flat [id, amount, id, amount...] lists in the
//order of the client's CastleAttackWaveVO, then maybe three support tools.
const FLANKS = [["M", "T"], ["L", "T"], ["R", "T"], ["M", "U"], ["L", "U"], ["R", "U"]]
const CACHE_TIME = 1000 * 60 * 5

const parsePreset = raw => {
    let content = raw.A
    if (typeof content == "string") {
        try { content = JSON.parse(content) }
        catch { content = undefined }
    }
    if (!Array.isArray(content))
        content = []

    return {
        name: String(raw.SN || `Preset ${Number(raw.S) + 1}`),
        flanks: FLANKS.map(([side, kind], i) => {
            const flat = Array.isArray(content[i]) ? content[i] : []
            const items = []
            for (let j = 0; j + 1 < flat.length; j += 2)
                if (Number(flat[j]) > 0 && Number(flat[j + 1]) > 0)
                    items.push([Number(flat[j]), Number(flat[j + 1])])
            return { side, kind, items }
        }),
        supportTools: (Array.isArray(content[6]) ? content[6] : []).map(Number).filter(id => id > 0).slice(0, 3)
    }
}

let cache = undefined
//Shared, so several baron plugins starting together ask the game only once
const getPresets = () => {
    if (cache && Date.now() - cache.time < CACHE_TIME)
        return cache.presets
    const request = { time: Date.now() }
    request.presets = (async () => {
        const answer = waitForResult("gas", 1000 * 10)
        sendXT("gas", "{}")
        const [obj, result] = await answer
        if (result != 0)
            throw new Error(`gas: ${result}`)
        console.debug("presets", JSON.stringify(obj))
        return Array.from(obj.S ?? []).filter(e => e).map(parsePreset)
    })()
    request.presets.catch(() => {
        if (cache == request)
            cache = undefined
    })
    cache = request
    return request.presets
}

const findPreset = (presets, name) => {
    const wanted = String(name).trim()
    return presets.find(e => e.name.trim() == wanted) ??
        presets.find(e => e.name.trim().toLowerCase() == wanted.toLowerCase())
}

const isEmpty = preset => !preset.flanks.some(e => e.kind == "U" && e.items.length > 0)

/**
 * Puts the preset on the first maxWaves waves. Like in the game, amounts are
 * cut to what the target's flank can hold, and locked slots are left out.
 * @param {{ L: { T: number, U: number }, M: { T: number, U: number }, R: { T: number, U: number } }} limits
 * @returns {{ needed: Map<number, number>, trimmed: boolean }} units the attack needs
 */
const fillFromPreset = (attackInfo, preset, limits, maxWaves) => {
    const needed = new Map()
    const need = (id, amount) => needed.set(id, (needed.get(id) ?? 0) + amount)
    let trimmed = false

    attackInfo.A.slice(0, maxWaves).forEach(wave =>
        preset.flanks.forEach(({ side, kind, items }) => {
            const slots = wave[side][kind]
            let free = Math.max(0, limits[side][kind])
            let used = 0
            for (const [id, wanted] of items) {
                const amount = used < slots.length ? Math.min(wanted, free) : 0
                if (amount < wanted)
                    trimmed = true
                if (amount <= 0)
                    continue
                slots[used][0] = id
                slots[used][1] = amount
                used++
                free -= amount
                need(id, amount)
            }
        }))

    preset.supportTools.forEach((id, i) => {
        attackInfo.AST[i] = id
        need(id, 1)
    })
    return { needed, trimmed }
}

/** @returns {Array<{ id: number, have: number, need: number }>} */
const getMissing = (needed, unitInventory) =>
    Array.from(needed, ([id, need]) => ({
        id, need, have: unitInventory?.find(e => e.unitID == id)?.ammount ?? 0
    })).filter(e => e.have < e.need)

const unitName = id => {
    const type = units.find(e => e.wodID == id)?.type
    if (!type)
        return `unit ${id}`
    //Big file: only read once something is really missing. The upper and lower
    //case of its keys differs from the unit types.
    const lang = require("../../lang.json")
    const key = `${type}_name`.toLowerCase()
    return lang[Object.keys(lang).find(e => e.toLowerCase() == key)] ?? type
}
const describeMissing = missing =>
    missing.map(e => `${unitName(e.id)} ${e.have}/${e.need}`).join(", ")

module.exports = { getPresets, findPreset, parsePreset, isEmpty, fillFromPreset, getMissing, describeMissing }
