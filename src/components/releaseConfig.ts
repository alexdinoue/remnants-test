import type { FactionId } from '../engine/types';

/**
 * External official Remnants Web Deckbuilder URL (`alexinoue.com`).
 * Players can build decks offline there and paste `?d=ID:QTY,...` links directly into
 * Solo Lobby, Online 1v1 Room Lobby, or the in-app Deck Builder.
 */
export const EXTERNAL_WEB_DECKBUILDER_URL = 'https://alexinoue.com/remnants/deck-builder/';

/**
 * Configurable community & supporter URLs (`docs/release/EXTENDED_BETA_AND_DEVLOG_PLAYBOOK.md` §2).
 * Leave `null` to hide any link in the client UI until the public URL is live.
 * 100% of lobbies, matchmaking, and cards remain completely free.
 */
export const DISCORD_INVITE_URL: string | null = null;
export const YOUTUBE_CHANNEL_URL: string | null = null;
export const SUPPORTER_URL: string | null = null;

export const RELEASE_TAGLINE =
  'Clash parallel realms across the Remnants of the Zal Empire — mix cards and game rules with the 4-Point Loyalty System.';

export interface FactionLoreDossier {
  epithet: string;
  quote: string;
  paragraphs: readonly string[];
}

export const WAVE_1_WORLD_LORE = {
  worldIntroTitle: 'The Remnants of Zal',
  worldIntroParagraphs: [
    'Ten thousand years ago, every known universe answered to one capital: the central realm of the Zal.',
    'From their white-stone cities, the Zal bridged parallel worlds, rewrote local laws of nature, bred new life in sealed vaults, and muted the powers of everyone beneath them. Then the subject realms rebelled. When the dust cleared, the bridges collapsed, the central hub fell dark, and the victorious worlds drifted apart—forgetting their former masters, forgetting one another, and slowly convincing themselves that their own corner of reality was the only one that existed.',
    'They were wrong.',
    'A threshold has opened back into the central hub. Exploratory armies stepping through expected gods or monsters; instead they found silent avenues, dead monoliths, and empty plazas—the Remnants of the Zal Empire. Better still (or considerably worse, depending on who lives next door), commanders discovered that the old pathways do not stop at the hub. They lead straight into other surviving realms.',
    'No one knows yet what re-opened the doors. Everyone intends to own whatever is on the other side.',
  ],
  lawsTitle: 'Laws of the Realms (Loyalty & Void)',
  lawsIntro:
    "Every universe runs on its own rules of magic, physics, and common sense. March too deep into a rival realm alone, and your home world's tricks begin to sputter out; fight on their soil long enough, and you fight by their laws. Commanders bypass this inconvenience through force concentration—anchoring enough troops, monuments, and supply lines (1 to 4 Loyalty Points) to drag a slice of their home reality across the threshold with them.",
  lawsBullets: [
    {
      label: 'Pure Allegiance (L4)',
      text: "Flood the field with a single realm's presence and its deepest laws bend the entire battleground to your will.",
    },
    {
      label: 'Divided Conduits (L3/L1, L2/L2, L1×4)',
      text: 'Split your concentration across multiple realms to weave hybrid doctrines no single universe could field alone.',
    },
    {
      label: 'Unanchored Assets (Void Cards)',
      text: 'Drag forces through a rift without the Loyalty required to sustain their native laws, and they arrive severed and silent—blank Void shells stripped of name, memory, and power.',
    },
    {
      label: 'Trace Contamination (L0)',
      text: "Capture a rival unit or scavenge foreign scrap, and a faint L0 echo of its home realm's rules clings to your army until the battle ends.",
    },
  ],
  invasionTitle: 'Invasion Mode (Campaign of the Realms)',
  invasionParagraphs: [
    'Standard skirmishes settle border disputes; Invasion Mode settles which universe gets to keep existing.',
    "Commanders march across connected realms with a 40-card army and a 15-card reserve. After each clash, the victor claims cards directly from the defeated commander's pool as Prizes—pressing captured foreign troops, relics, and strange local physics (L0) into their own ranks for subsequent battles until only one realm can still field a legal army.",
  ],
} as const;

export const WAVE_1_FACTION_DOSSIERS: Partial<Record<FactionId, FactionLoreDossier>> = {
  Kingdom: {
    epithet: 'The Inheritors of Stone',
    quote:
      'A wall does not require mana. It requires masons, orders, and someone standing behind it with a crossbow.',
    paragraphs: [
      'Long before the ancient Rebellion, the Kingdom realm learned fortification, siegecraft, and structured battle-magic from the Zal. Across millennia of isolation, those lessons calcified into a disciplined feudal war machine—and it was likely Kingdom surveyors who cracked open the first forgotten doorway back into the central Zal hub.',
      "Kingdom armies spend no volatile mana. Instead, they escalate through strict civic and military mobilization (LV 1 to LV 9): Peasants and Palisades hold the early line (Shelter), Scholars and Tax Collectors grease the bureaucracy (Pay), Keep commanders drill nameless rank-and-file soldiers into lethal formations, and late-war Castles and Firestorms crush whatever survived the siege. Just don't ask where the Noble went when an arrow came his way—he traded a rank of realm progress (-1 LV) to make sure it hit someone cheaper.",
    ],
  },
  Sorcerers: {
    epithet: 'The Bloodline Alchemists',
    quote: "Matter is merely mana that hasn't been properly persuaded yet.",
    paragraphs: [
      'Distantly related by blood to the ancient Zal themselves, the Sorcerers view physical reality as an inefficient storage format. Where lesser realms mine ore or levy peasants, a Sorcerer simply unravels nearby matter—weapons, ruins, spells, and occasionally an unlucky Assistant—into raw Magic Points (MP).',
      'At higher devotion ([L3]), Sorcerers abandon natural momentum altogether: nothing discarded ever returns to its old shape, natural deck reshuffling ceases, and every fallen scrap dissolves permanently into MP to feed towering Immortal Constructs, Starved Wraiths, and Back-row spell artillery—or gets burned straight into Oblivion (Void Anchor, Implode, Mana Destruction). Given twenty quiet seconds, a Sorcerer enclave will convert half the battlefield into a battery and erase the other half. The trick is not giving them twenty quiet seconds.',
    ],
  },
  Arena: {
    epithet: 'The Ten-Thousand-Year Show',
    quote: 'Win and they love you. Die spectacularly and they boo loud enough to pay for the dinosaur.',
    paragraphs: [
      'Before the Cutoff, the Arena universe was built—or ruthlessly remodeled—by the Zal as an imperial entertainment dome where captive realms were forced to fight for the amusement of the capital. When the Zal vanished ten millennia ago, nobody unlocked the gates from the outside, so the inmates simply kept the schedule running and promoted themselves to management.',
      "Inside Arena's universe, bloodsport theater isn't a pastime; it is the baseline law of existence. Only a handful of Headliners (1, or 3 at [L3]) may hold the ring at once while an infinite Crowd packs the back rows, turning enemy knockouts into Cheers and allied disasters into Boos. To outsiders from Kingdom or Sorcerers, pausing a lethal border war for a Halftime Show, Beverage Distributors, or Send in the Clowns borders on madness. To an Event Organizer, the reopening of the multiverse just means fresh out-of-town talent—and the ticket sales are phenomenal.",
    ],
  },
};
