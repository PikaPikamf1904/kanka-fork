// Common equipment and magic items from the D&D 2024 System Reference Document (SRD 5.2), for the
// Treasury's "add from the rules" picker. Only names and short rules facts are included (damage,
// properties, Armor Class, rarity, attunement); descriptions are summaries, not the SRD text. No
// sourcebook content beyond the SRD is included. Prices and weights are left out on purpose:
// Chronicle does not track encumbrance or shopping.
import type { Category, Rarity } from './treasury.ts';

export const SRD_ATTRIBUTION =
  'This work includes material from the System Reference Document 5.2 ("SRD 5.2") by Wizards of the Coast LLC, ' +
  'available at https://www.dndbeyond.com/srd. The SRD 5.2 is licensed under the Creative Commons Attribution 4.0 ' +
  'International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.';

export interface SrdItem {
  key: string;
  name: string;
  category: Category;
  rarity: Rarity;
  attunement?: boolean;
  /** One line of rules facts. */
  facts: string;
}

const w = (name: string, facts: string): SrdItem => ({ key: slug(name), name, category: 'weapon', rarity: 'mundane', facts });
const a = (name: string, facts: string): SrdItem => ({ key: slug(name), name, category: 'armor', rarity: 'mundane', facts });
const g = (name: string, facts = '', category: Category = 'gear'): SrdItem => ({ key: slug(name), name, category, rarity: 'mundane', facts });
const m = (name: string, rarity: Rarity, facts: string, attunement = false, category: Category = 'magic'): SrdItem =>
  ({ key: slug(name), name, category, rarity, attunement, facts });
function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export const SRD_ITEMS: SrdItem[] = [
  // Simple weapons
  w('Club', '1d4 bludgeoning · Light · Mastery: Slow'),
  w('Dagger', '1d4 piercing · Finesse, Light, Thrown (20/60) · Mastery: Nick'),
  w('Greatclub', '1d8 bludgeoning · Two-Handed · Mastery: Push'),
  w('Handaxe', '1d6 slashing · Light, Thrown (20/60) · Mastery: Vex'),
  w('Javelin', '1d6 piercing · Thrown (30/120) · Mastery: Slow'),
  w('Light Hammer', '1d4 bludgeoning · Light, Thrown (20/60) · Mastery: Nick'),
  w('Mace', '1d6 bludgeoning · Mastery: Sap'),
  w('Quarterstaff', '1d6 bludgeoning · Versatile (1d8) · Mastery: Topple'),
  w('Sickle', '1d4 slashing · Light · Mastery: Nick'),
  w('Spear', '1d6 piercing · Thrown (20/60), Versatile (1d8) · Mastery: Sap'),
  w('Dart', '1d4 piercing · Finesse, Thrown (20/60) · Mastery: Vex'),
  w('Light Crossbow', '1d8 piercing · Ammunition (80/320), Loading, Two-Handed · Mastery: Slow'),
  w('Shortbow', '1d6 piercing · Ammunition (80/320), Two-Handed · Mastery: Vex'),
  w('Sling', '1d4 bludgeoning · Ammunition (30/120) · Mastery: Slow'),
  // Martial weapons
  w('Battleaxe', '1d8 slashing · Versatile (1d10) · Mastery: Topple'),
  w('Flail', '1d8 bludgeoning · Mastery: Sap'),
  w('Glaive', '1d10 slashing · Heavy, Reach, Two-Handed · Mastery: Graze'),
  w('Greataxe', '1d12 slashing · Heavy, Two-Handed · Mastery: Cleave'),
  w('Greatsword', '2d6 slashing · Heavy, Two-Handed · Mastery: Graze'),
  w('Halberd', '1d10 slashing · Heavy, Reach, Two-Handed · Mastery: Cleave'),
  w('Lance', '1d10 piercing · Heavy, Reach, Two-Handed (unless mounted) · Mastery: Topple'),
  w('Longsword', '1d8 slashing · Versatile (1d10) · Mastery: Sap'),
  w('Maul', '2d6 bludgeoning · Heavy, Two-Handed · Mastery: Topple'),
  w('Morningstar', '1d8 piercing · Mastery: Sap'),
  w('Pike', '1d10 piercing · Heavy, Reach, Two-Handed · Mastery: Push'),
  w('Rapier', '1d8 piercing · Finesse · Mastery: Vex'),
  w('Scimitar', '1d6 slashing · Finesse, Light · Mastery: Nick'),
  w('Shortsword', '1d6 piercing · Finesse, Light · Mastery: Vex'),
  w('Trident', '1d8 piercing · Thrown (20/60), Versatile (1d10) · Mastery: Topple'),
  w('Warhammer', '1d8 bludgeoning · Versatile (1d10) · Mastery: Push'),
  w('War Pick', '1d8 piercing · Versatile (1d10) · Mastery: Sap'),
  w('Whip', '1d4 slashing · Finesse, Reach · Mastery: Slow'),
  w('Blowgun', '1 piercing · Ammunition (25/100), Loading · Mastery: Vex'),
  w('Hand Crossbow', '1d6 piercing · Ammunition (30/120), Light, Loading · Mastery: Vex'),
  w('Heavy Crossbow', '1d10 piercing · Ammunition (100/400), Heavy, Loading, Two-Handed · Mastery: Push'),
  w('Longbow', '1d8 piercing · Ammunition (150/600), Heavy, Two-Handed · Mastery: Slow'),
  // Armor
  a('Padded Armor', 'Light · AC 11 + Dex modifier · Stealth disadvantage'),
  a('Leather Armor', 'Light · AC 11 + Dex modifier'),
  a('Studded Leather Armor', 'Light · AC 12 + Dex modifier'),
  a('Hide Armor', 'Medium · AC 12 + Dex modifier (max 2)'),
  a('Chain Shirt', 'Medium · AC 13 + Dex modifier (max 2)'),
  a('Scale Mail', 'Medium · AC 14 + Dex modifier (max 2) · Stealth disadvantage'),
  a('Breastplate', 'Medium · AC 14 + Dex modifier (max 2)'),
  a('Half Plate Armor', 'Medium · AC 15 + Dex modifier (max 2) · Stealth disadvantage'),
  a('Ring Mail', 'Heavy · AC 14 · Stealth disadvantage'),
  a('Chain Mail', 'Heavy · AC 16 · Strength 13 · Stealth disadvantage'),
  a('Splint Armor', 'Heavy · AC 17 · Strength 15 · Stealth disadvantage'),
  a('Plate Armor', 'Heavy · AC 18 · Strength 15 · Stealth disadvantage'),
  a('Shield', '+2 AC'),
  // Adventuring gear and ammunition
  g('Arrows', 'Ammunition for bows'),
  g('Bolts', 'Ammunition for crossbows'),
  g('Sling Bullets', 'Ammunition for slings'),
  g('Backpack'), g('Bedroll'), g('Blanket'), g('Caltrops'), g('Ball Bearings'), g('Chain'), g('Crowbar'), g('Grappling Hook'),
  g('Hooded Lantern'), g('Lamp'), g('Manacles'), g('Mirror'), g('Oil', 'A flask of lamp oil'), g('Rope'), g('Tinderbox'),
  g('Torch'), g('Waterskin'), g('Spyglass'), g('Tent'), g('Hunting Trap'), g('Climber\'s Kit'), g('Healer\'s Kit'),
  g('Thieves\' Tools'), g('Component Pouch'), g('Holy Symbol'), g('Arcane Focus'), g('Druidic Focus'), g('Book'), g('Ink'),
  g('Paper'), g('Parchment'), g('Map'), g('Signal Whistle'),
  g('Rations', 'One day of travel food', 'consumable'),
  g('Antitoxin', 'Advantage on saving throws against poison for 1 hour', 'consumable'),
  g('Alchemist\'s Fire', 'Thrown; sets the target on fire', 'consumable'),
  g('Acid', 'A vial thrown to damage a target', 'consumable'),
  g('Holy Water', 'A flask that harms Fiends and Undead', 'consumable'),
  g('Basic Poison', 'Coats a weapon or ammunition', 'consumable'),
  // Magic items
  m('Potion of Healing', 'common', 'Regain 2d4 + 2 Hit Points', false, 'consumable'),
  m('Potion of Greater Healing', 'uncommon', 'Regain 4d4 + 4 Hit Points', false, 'consumable'),
  m('Potion of Superior Healing', 'rare', 'Regain 8d4 + 8 Hit Points', false, 'consumable'),
  m('Potion of Supreme Healing', 'very_rare', 'Regain 10d4 + 20 Hit Points', false, 'consumable'),
  m('Potion of Climbing', 'common', 'A climb speed for 1 hour', false, 'consumable'),
  m('Potion of Water Breathing', 'uncommon', 'Breathe underwater for 24 hours', false, 'consumable'),
  m('Potion of Fire Breath', 'uncommon', 'Exhale fire for 1 hour', false, 'consumable'),
  m('Potion of Invisibility', 'very_rare', 'Invisible for 1 hour', false, 'consumable'),
  m('Spell Scroll', 'unknown', 'A spell written to be cast once; rarity depends on the spell', false, 'consumable'),
  m('Dust of Disappearance', 'uncommon', 'Everyone nearby becomes invisible', false, 'consumable'),
  m('Weapon, +1', 'uncommon', '+1 to attack and damage rolls'),
  m('Weapon, +2', 'rare', '+2 to attack and damage rolls'),
  m('Weapon, +3', 'very_rare', '+3 to attack and damage rolls'),
  m('Ammunition, +1', 'uncommon', '+1 to attack and damage rolls'),
  m('Armor, +1', 'rare', '+1 AC'),
  m('Shield, +1', 'uncommon', '+1 AC on top of the shield\'s bonus'),
  m('Adamantine Armor', 'uncommon', 'Critical Hits against you become normal hits'),
  m('Mithral Armor', 'uncommon', 'No Strength requirement or Stealth disadvantage'),
  m('Sentinel Shield', 'uncommon', 'Advantage on Initiative and Wisdom (Perception) checks'),
  m('Bag of Holding', 'uncommon', 'Holds far more than its size'),
  m('Boots of Elvenkind', 'uncommon', 'Silent steps'),
  m('Cloak of Elvenkind', 'uncommon', 'Harder to see', true),
  m('Cloak of Protection', 'uncommon', '+1 AC and saving throws', true),
  m('Ring of Protection', 'rare', '+1 AC and saving throws', true),
  m('Gauntlets of Ogre Power', 'uncommon', 'Strength 19', true),
  m('Headband of Intellect', 'uncommon', 'Intelligence 19', true),
  m('Amulet of Health', 'rare', 'Constitution 19', true),
  m('Bracers of Archery', 'uncommon', 'Bonus to damage with bows', true),
  m('Boots of Striding and Springing', 'uncommon', 'Speed 30 feet; jump farther', true),
  m('Ring of Jumping', 'uncommon', 'Cast Jump at will', true),
  m('Ring of Swimming', 'uncommon', 'A swim speed'),
  m('Ring of Feather Falling', 'rare', 'Fall gently', true),
  m('Periapt of Wound Closure', 'uncommon', 'Stabilise automatically; heal more', true),
  m('Pearl of Power', 'uncommon', 'Regain a spent spell slot', true),
  m('Goggles of Night', 'uncommon', 'Darkvision'),
  m('Immovable Rod', 'uncommon', 'Stays fixed in place at the press of a button'),
  m('Wand of Magic Missiles', 'uncommon', 'Charges for Magic Missile'),
  m('Driftglobe', 'uncommon', 'A floating light'),
  m('Rope of Climbing', 'uncommon', 'Moves and knots itself on command'),
  m('Decanter of Endless Water', 'uncommon', 'Pours water on command'),
  m('Alchemy Jug', 'uncommon', 'Produces a chosen liquid each day'),
  m('Lantern of Revealing', 'uncommon', 'Its light shows invisible things'),
  m('Elixir of Health', 'rare', 'Cures diseases and several conditions', false, 'consumable'),
];

/** Up to `limit` catalog items whose name contains every word of the query. */
export function searchSrd(query: string, limit = 12): SrdItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return SRD_ITEMS.filter((i) => words.every((wd) => i.name.toLowerCase().includes(wd))).slice(0, limit);
}
