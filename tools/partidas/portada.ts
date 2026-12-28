/** Las cifras que la portada y el README cuentan, sacadas del juego. Lo corre `tests/portada.test.js`. */

import { SUMMON_COOLDOWN } from '@/economy/items';
import { DRAFT_CARDS, EVOLUTIONS } from '@/gameplay/draft';
import { WAVES_TOTAL } from '@/gameplay/waves';
import { HERO_KEYS } from '@/net/protocol';

console.log(
  JSON.stringify({
    cartas: DRAFT_CARDS.length,
    evoluciones: EVOLUTIONS.length,
    oleadas: WAVES_TOTAL,
    espera: SUMMON_COOLDOWN,
    heroes: HERO_KEYS,
  }),
);
