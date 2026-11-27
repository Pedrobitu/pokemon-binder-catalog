/**
 * Tipo de cada produto lacrado, pelo nome em inglês do TCGplayer. A ordem da lista é a ordem
 * em que o app mostra os grupos (o mais comum primeiro; caixas de atacado no fim).
 */
export const PRODUCT_KINDS = [
  'booster-box', //    Booster Box / display de 36
  'etb', //            Elite Trainer Box
  'booster-bundle', // Booster Bundle (6 boosters)
  'booster-pack', //   booster avulso, sleeved, art bundle, fun pack
  'blister', //        blisters de 1 ou 3 boosters, checklane
  'build-battle', //   Build & Battle Box e os antigos kits de pré-lançamento
  'collection', //     coleções, boxes especiais, premium, file sets, collector chests
  'tin', //            latas
  'deck', //           decks, starter sets
  'other',
  'case', //           caixas de atacado (case de booster box, display de bundles, latas ou Build & Battle)
] as const
export type ProductKind = (typeof PRODUCT_KINDS)[number]

export function productKind(name: string): ProductKind {
  const n = name.toLowerCase()
  if (/\bcase\b/.test(n)) return 'case'
  // "Booster Display" é o booster box; "Booster Bundle Display" e "Mini Tin Display" são caixas de atacado
  if (/\bdisplay\b/.test(n) && !/booster display|display box/.test(n)) return 'case'
  if (/build\s*(&|and)\s*battle|prerelease kit|launch kit/.test(n)) return 'build-battle'
  if (/elite trainer box/.test(n)) return 'etb'
  if (/booster bundle/.test(n)) return 'booster-bundle'
  if (/booster box|booster display|display box/.test(n)) return 'booster-box'
  if (/blister|checklane/.test(n)) return 'blister'
  if (/\btins?\b/.test(n)) return 'tin'
  if (/booster pack|sleeved booster|fun pack|\bpacks?\b/.test(n)) return 'booster-pack'
  if (/\bdecks?\b|starter set|battle academy|trainer kit|my first battle/.test(n)) return 'deck'
  if (/collection|\bbox\b|premium|bundle|\bset\b|file|binder|portfolio|chest/.test(n)) return 'collection'
  return 'other'
}
