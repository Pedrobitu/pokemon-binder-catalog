/**
 * Etapa 1b: produtos lacrados de cada coleção (booster, booster box, ETB, blisters, boxes...),
 * do catálogo do TCGplayer espelhado pelo tcgcsv.com (público e gratuito, atualizado todo dia).
 *
 *   node src/fetchProducts.ts      (roda depois de src/fetch.ts: usa as coleções da TCGdex em raw/)
 *
 * - Cada coleção da TCGdex é ligada a um "grupo" do TCGplayer: as internacionais pelo nome (sem os
 *   prefixos "SV01:", "XY -", "EX "), as japonesas pela sigla (SV2a, M7). Ver `matchGroups`.
 * - Um grupo só é baixado de novo quando o `modifiedOn` dele muda; o que já foi baixado fica em
 *   raw/tcgcsv/products/<grupo>.json (no GitHub Actions essa pasta passa de uma execução para a
 *   outra pelo cache). Assim, num dia comum, são poucas dezenas de pedidos.
 * - Falha no tcgcsv NÃO derruba a montagem do catálogo: valem os arquivos já baixados e o
 *   status vai para raw/tcgcsv/status.json. Sem nenhum arquivo, o build reaproveita os produtos
 *   do catálogo publicado (ver src/build.ts).
 */
import { existsSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { PATHS, TCGCSV_BASE, TCGCSV_CATEGORIES, type Region } from './config.ts'
import { readJson, writeFileAtomic } from './lib/files.ts'
import { fetchWithRetry, mapLimit } from './lib/http.ts'
import type { RawSet } from './tcgdex-types.ts'

interface Group {
  groupId: number
  name: string
  abbreviation: string | null
  publishedOn: string
  modifiedOn: string
}
interface TcgcsvProduct {
  productId: number
  name: string
  imageUrl: string | null
  extendedData?: { name: string; value: string }[]
}
/** O que fica guardado de cada grupo: só os produtos lacrados. */
export interface GroupProducts {
  groupId: number
  modifiedOn: string
  products: { id: number; name: string; image: string | null }[]
}
export interface ProductMapping {
  setId: string
  groupId: number
  groupName: string
  modifiedOn: string
}

const dir = resolve(PATHS.raw, 'tcgcsv')
const productsDir = resolve(dir, 'products')

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()

/** Formas do nome do grupo do TCGplayer que podem bater com o nome da coleção na TCGdex. */
function groupKeys(name: string): string[] {
  const noPrefix = name.replace(/^[A-Za-z0-9]{1,8}:\s*/, '') // "SV01: Scarlet & Violet Base Set"
  return [
    ...new Set(
      [name, noPrefix, noPrefix.replace(/^(XY|SM)\s*-\s*/, ''), noPrefix.replace(/^EX\s+/, ''), noPrefix.replace(/\s+Base Set$/, '')].map(norm),
    ),
  ]
}

/** Nomes da TCGdex que o TCGplayer escreve de outro jeito (normalizados). */
const NAME_ALIASES: Record<string, string> = {
  '151': 'scarlet and violet 151',
  'sun and moon': 'sm base set',
  xy: 'xy base set',
  'expedition base set': 'expedition',
  'pokemon rumble': 'rumble',
  '30th classic collection': '30th celebration classic collection',
}

/** Coleção da TCGdex → grupo do TCGplayer (no máximo um por coleção; ambíguos ficam de fora). */
export function matchGroups(region: Region, sets: RawSet[], groups: Group[]): Map<string, Group> {
  const out = new Map<string, Group>()
  if (region === 'ja') {
    const byAbbr = new Map<string, Group[]>()
    for (const g of groups) {
      const k = (g.abbreviation ?? '').toLowerCase()
      if (k) byAbbr.set(k, [...(byAbbr.get(k) ?? []), g])
    }
    for (const s of sets) {
      const found = byAbbr.get(s.id.toLowerCase())
      if (found?.length === 1) out.set(`ja:${s.id}`, found[0]!)
    }
    return out
  }
  const byKey = new Map<string, Group[]>()
  for (const g of groups) for (const k of groupKeys(g.name)) byKey.set(k, [...(byKey.get(k) ?? []), g])
  for (const s of sets) {
    const key = NAME_ALIASES[norm(s.name)] ?? norm(s.name)
    const found = byKey.get(key)
    if (found?.length === 1) out.set(`intl:${s.id}`, found[0]!)
  }
  return out
}

/** Produto lacrado: sem número de carta nem raridade, e não é código digital do TCG Live. */
export function isSealed(p: TcgcsvProduct): boolean {
  if (/^code card/i.test(p.name.trim())) return false
  return !(p.extendedData ?? []).some((e) => e.name === 'Number' || e.name === 'Rarity')
}

/** Com o tcgcsv fora do ar, para de tentar depois de tantos grupos com falha (cada um já tenta 3 vezes). */
const MAX_FAILED_GROUPS = 10

async function getJson<T>(url: string, tries = 4): Promise<T> {
  const res = await fetchWithRetry(url, {}, tries)
  const body = (await res.json()) as { success?: boolean; results?: T; errors?: unknown[] }
  if (body.success === false || !body.results) throw new Error(`${url}: resposta sem resultados (${JSON.stringify(body.errors ?? []).slice(0, 200)})`)
  return body.results
}

const status = {
  ok: true,
  fetchedAt: new Date().toISOString(),
  error: null as string | null,
  mappedSets: 0,
  downloaded: 0,
  reused: 0,
  failedGroups: [] as number[],
}

try {
  const mapping: ProductMapping[] = []
  const wanted = new Map<number, Group>()
  for (const [region, category] of Object.entries(TCGCSV_CATEGORIES) as [Region, number][]) {
    const lang = region === 'ja' ? 'ja' : 'en'
    const sets = await readJson<RawSet[]>(resolve(PATHS.raw, 'tcgdex', lang, 'sets.json'))
    const groups = await getJson<Group[]>(`${TCGCSV_BASE}/${category}/groups`)
    const matched = matchGroups(region, sets, groups)
    for (const [setId, g] of matched) {
      mapping.push({ setId, groupId: g.groupId, groupName: g.name, modifiedOn: g.modifiedOn })
      wanted.set(g.groupId, g)
    }
    console.log(`tcgcsv [${region}]: ${groups.length} grupos, ${matched.size} de ${sets.length} coleções ligadas`)
  }
  status.mappedSets = mapping.length

  const categoryOf = new Map(mapping.map((m) => [m.groupId, m.setId.startsWith('ja:') ? TCGCSV_CATEGORIES.ja : TCGCSV_CATEGORIES.intl]))
  await mapLimit([...wanted.values()], 2, async (g) => {
    const path = resolve(productsDir, `${g.groupId}.json`)
    const cached = existsSync(path) ? await readJson<GroupProducts>(path).catch(() => null) : null
    if (cached && cached.modifiedOn === g.modifiedOn) {
      status.reused++
      return
    }
    if (status.failedGroups.length >= MAX_FAILED_GROUPS) {
      status.failedGroups.push(g.groupId)
      return
    }
    try {
      const products = await getJson<TcgcsvProduct[]>(`${TCGCSV_BASE}/${categoryOf.get(g.groupId)}/${g.groupId}/products`, 3)
      const data: GroupProducts = {
        groupId: g.groupId,
        modifiedOn: g.modifiedOn,
        products: products.filter(isSealed).map((p) => ({ id: p.productId, name: p.name.trim(), image: p.imageUrl || null })),
      }
      await writeFileAtomic(path, JSON.stringify(data))
      status.downloaded++
    } catch (e) {
      // Fica o arquivo anterior (se houver); o grupo é baixado de novo amanhã
      status.failedGroups.push(g.groupId)
      console.warn(`tcgcsv: grupo ${g.groupId} (${g.name}) falhou: ${e instanceof Error ? e.message : String(e)}`)
    }
  })

  // Grupos que deixaram de ser ligados a alguma coleção não ficam no cache para sempre
  if (existsSync(productsDir)) {
    for (const f of await readdir(productsDir)) {
      const id = Number(f.replace(/\.json$/, ''))
      if (f.endsWith('.json') && !wanted.has(id)) await rm(resolve(productsDir, f), { force: true })
    }
  }
  await writeFileAtomic(resolve(dir, 'mapping.json'), JSON.stringify(mapping, null, 1))
} catch (e) {
  status.ok = false
  status.error = e instanceof Error ? e.message : String(e)
  console.warn(`tcgcsv indisponível: ${status.error}. O catálogo sai com os produtos já baixados (ou os do publicado).`)
}

await writeFileAtomic(resolve(dir, 'status.json'), JSON.stringify(status, null, 2))
console.log(
  `Produtos: ${status.mappedSets} coleções ligadas, ${status.downloaded} grupos baixados, ${status.reused} sem mudança` +
    (status.failedGroups.length ? `, ${status.failedGroups.length} com falha` : ''),
)
