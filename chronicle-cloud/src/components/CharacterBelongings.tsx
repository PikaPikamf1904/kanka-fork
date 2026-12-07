import { Link } from 'react-router';
import { DENOMS, formatCoins, loadCharacterInventory, purseOf } from '../lib/treasury.ts';
import { useLoad } from '../lib/useLoad.ts';

/** On a party character's page: what they carry, briefly, with a link to the Treasury. */
export function CharacterBelongings({ characterId }: { characterId: string }) {
  const { data } = useLoad(() => loadCharacterInventory(characterId), [characterId]);
  if (!data) return null;
  const purse = purseOf(data.holder);
  const equipped = data.items.filter((i) => i.equipped);
  const notable = data.items.filter((i) => !i.equipped && (i.category === 'magic' || i.category === 'quest' || (i.rarity !== 'mundane' && i.rarity !== 'unknown')));
  const empty = data.items.length === 0 && !DENOMS.some((d) => purse[d]);
  return (
    <section className="article-section character-belongings" aria-labelledby="character-belongings">
      <h2 id="character-belongings">Belongings</h2>
      {empty ? (
        <p className="muted">Nothing recorded yet.</p>
      ) : (
        <>
          <p><strong>Purse:</strong> {formatCoins(purse)}</p>
          {equipped.length > 0 && <p><strong>Equipped:</strong> {equipped.map((i) => i.name).join(', ')}</p>}
          {notable.length > 0 && <p><strong>Of note:</strong> {notable.map((i) => i.name).join(', ')}</p>}
          <p className="muted">{data.items.reduce((n, i) => n + i.quantity, 0)} things carried in all.</p>
        </>
      )}
      <p><Link to={`/treasury?c=${characterId}`}>Open in the Treasury →</Link></p>
    </section>
  );
}
