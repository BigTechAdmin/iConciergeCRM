/**
 * sr-vocab.ts — the word classes the on-device request classifier reasons with.
 *
 * Both on-device classifiers (the resident one in PortalService.aiCreateRequest
 * and the staff one in SrService.interpret) score a resident's sentence against
 * the request-type catalogue by shared words. A bag of words has no idea what a
 * word is FOR, and two whole classes of word were quietly deciding requests:
 *
 *   1. FAULT words — "broken", "damaged", "missing". `GENERIC_TERMS` (moved here
 *      from PortalService, unchanged) says such a word may add to a score but may
 *      never on its own make a type eligible. "broken streetlight" used to be
 *      **Bin - Repair or Replace**, because "Broken" was literally one of that
 *      type's synonyms and nothing else in the sentence was.
 *
 *   2. PLACE words — "park", "car park", "bus shelter", "toilet". This file's
 *      other half. The mirror failure: the words naming WHERE outscored the word
 *      naming WHAT. "graffiti on the skate park wall" was **Park / Reserve
 *      Maintenance**, because "park" is one of that type's synonyms and it
 *      matched at the same weight as "graffiti" did for Graffiti Removal — so a
 *      graffiti report, which in NSW carries a statutory removal timeframe, was
 *      routed to general park maintenance and the graffiti crew never saw it.
 *
 *   3. SUBJECT words: "dog", "bin", "illegal". The third of the three, added
 *      after **"a dog attacked my child" was answered with Dead Animal
 *      Removal**. A word that several types claim as their own identity says
 *      only which area of council business the request belongs to; the types
 *      inside that area differ over what has gone WRONG with the subject, which
 *      is the part such a word cannot speak to. `sharedSubjectTerms()` counts
 *      them off the council's own catalogue rather than listing them.
 *
 * THE RULE, stated once and applied to every type in the catalogue:
 *
 *      Rank types on the weight of the words that name the PROBLEM — the words
 *      of the type's own name or synonyms that are not a generic fault word, not
 *      a place word, and not a subject word several types share. Only where that
 *      is equal, including where both are nil, does the TOTAL score decide.
 *
 * So a place word locates the request but never argues for a KIND of request.
 * "graffiti in the car park" cannot be a carpark job on the strength of "car"
 * and "park", however many place words the sentence piles up.
 *
 * It yields rather than disqualifies, which is the whole reason it is safe: a
 * place word still scores and still makes a type eligible, so a resident who
 * names ONLY a place ("the bus shelter roof is leaking", "the park bench is
 * broken") still gets the type that is genuinely about that place — nothing
 * outranks it. The rule only bites when the resident named a problem AND a
 * place, which is exactly the case that was being got wrong. It is also why the
 * place type stays in the suggested alternatives either way.
 *
 * WHY IT WILL NOT ROT. Nothing here names a request type, so no priority list
 * has to be maintained as the catalogue changes. The place vocabulary is:
 *
 *   • `PLACE_TERMS` — a seed lexicon of ordinary public-place nouns. Like
 *     GENERIC_TERMS it is a word class, not a type list: no entry is the
 *     identifying noun of any fault.
 *   • plus terms DERIVED from whatever catalogue the council has configured, by
 *     `settingTerms()` below — English puts the modifier in front of the head
 *     noun, so the word standing in front of a place names a KIND of that place
 *     ("CAR park", "BUS shelter", "SKATE park"), and is a place itself. A
 *     council that adds "Skate Park Maintenance" with synonyms "Skate park,
 *     Skate bowl" gets "skate" treated as a setting without anyone editing this
 *     file.
 */

/** Words that describe a FAULT rather than a THING, and can therefore never on
 *  their own make a request type eligible.
 *
 *  "broken streetlight" used to classify as **Bin - Repair or Replace**. Not a
 *  code bug: that type's seeded synonyms contained the bare word "Broken", and
 *  there was no street-lighting type in the catalogue at all. The failure mode
 *  is worth stating because it is counter-intuitive — a generic word used by
 *  exactly ONE type is the most dangerous synonym there is. IDF rewards a term
 *  that appears in few types, so "Broken" scored at the maximum; and because a
 *  synonym counts as a STRONG hit, that one adjective was also what qualified
 *  the type to be chosen at all. One word, doing both jobs, for a sentence that
 *  had nothing to do with bins. It would have taken broken footpaths, broken
 *  fences and broken playground equipment with it.
 *
 *  db/seed/0093 takes the bare adjectives out of the catalogue. This set closes
 *  the mechanism as well as the instance: a generic term still CONTRIBUTES to a
 *  score (a "damaged" that agrees with the rest of the sentence is real
 *  evidence), but it can no longer be the thing that makes a type a candidate.
 *  A type earns its place by having its own noun in the text.
 *
 *  Nothing here is the identifying word of any type — every type that legitimately
 *  contains one of these in its name also contains its own noun ("Kerb & Gutter
 *  DAMAGE", "Dead Animal REMOVAL", "Asbestos COMPLAINT"), which is what will
 *  match instead. "public" is here for the same reason as "council": it says
 *  whose land the problem is on, not what the problem is, and on its own it sent
 *  "the public toilet at the park is vandalised" to Public Place Bin.
 *
 *  "place" is here for the third time round the same lesson, one word further
 *  along that type's name. With "public" demoted, "place" was the only word of
 *  **Public Place Bin - Overflowing or Damaged** left that a sentence could hit
 *  strongly, and a resident writing "Something is not right near my place."
 *  named no problem at all and got a bin job back, confidently. Like "public" it
 *  says WHERE, in the vaguest possible terms; it is nobody's problem noun, and
 *  the type it comes from is still recognised by "bin", which every one of its
 *  synonyms carries.
 *
 *  It belongs HERE rather than in PLACE_TERMS below, and the difference decides
 *  whether the defect is fixed. A place word only ever YIELDS: it still scores
 *  and still makes its type eligible, so with nothing else in the sentence to
 *  yield to, "near my place" would have gone on returning Public Place Bin. A
 *  generic word cannot make a type ELIGIBLE, which is the property this sentence
 *  needs, and the classifier then declines it honestly instead of guessing. The
 *  strong-hit rule itself is untouched and is if anything stricter: a type is
 *  still chosen only on a word from its own name or synonyms, which is what
 *  stops "pothole" ever resolving to Abandoned Vehicles.
 *
 *  THE FOURTH TIME, AND THE LAST ONE-AT-A-TIME. "there are bees on the land at
 *  2 Worth Street, Chullora" came back, confidently, as **Overgrown Vegetation
 *  on Council Land**. The whole match was the word "land", which is in that
 *  type's own NAME and so counted as a strong hit; nothing else in the sentence
 *  touched the type at all. Identical in shape to "place", one type further
 *  along, and reported by the same customer, which is the sign that fixing this
 *  class one word per report is not a strategy.
 *
 *  So the sweep below is the class rather than the instance: a word that appears
 *  in a request type's NAME but names WHERE the problem is, or WHOSE the land
 *  is, rather than WHAT is wrong. They are read off this catalogue's own names
 *  ("Overgrown Vegetation on Council LAND", "Bees on Council LAND", "Illegal
 *  Business/Unlawful Use of PREMISES", "Rates and PROPERTY", "Parks and Open
 *  SPACE", "Noise Pollution - RESIDENTIAL"), with the ordinary near neighbours
 *  "area", "site" and "zone" added so the next council to write "Depot Site
 *  Maintenance" does not rediscover this. Every one of those types keeps its own
 *  problem noun (overgrown, vegetation, bees, unlawful, rates, parks, noise), so
 *  nothing loses the word it is actually recognised by.
 *
 *  They go HERE and not in PLACE_TERMS for the reason spelled out for "place"
 *  above: a place word yields but still makes its type eligible, so as place
 *  words they would have gone on letting a sentence with no problem in it
 *  choose a type on the strength of "land". */
export const GENERIC_TERMS: ReadonlySet<string> = new Set([
  'broken', 'break', 'breaking', 'damage', 'damaged', 'damaging', 'missing', 'repair', 'repairs',
  'fix', 'fixed', 'fixing', 'fault', 'faulty', 'faults', 'replace', 'replacement', 'remove', 'removal',
  'new', 'old', 'dirty', 'blocked', 'dangerous', 'unsafe', 'urgent', 'issue', 'issues', 'problem',
  'problems', 'report', 'reported', 'reporting', 'complaint', 'complain', 'request', 'requests',
  'maintenance', 'service', 'services', 'general', 'council', 'public', 'place', 'clean', 'cleaning', 'stolen', 'lost',
  'full', 'down', 'need', 'needs', 'needed', 'help', 'bad', 'poor', 'big', 'small', 'large',
  'another', 'additional', 'extra', 'again', 'still',
  // The place-and-possessor sweep. See the note above: each of these is a word
  // that a request type's NAME uses to say where the problem is or whose land it
  // is on, and none of them is the noun any type is recognised by.
  'land', 'lands', 'premises', 'property', 'properties', 'residential', 'space', 'spaces',
  'area', 'areas', 'site', 'sites', 'zone', 'zones',
  // "hazard" sits with "dangerous" and "unsafe" directly above it: it says a
  // thing is a risk, never what the thing is. It was a bare synonym of Asbestos
  // Complaint and half of Footpath Maintenance's "Trip hazard", so on its own it
  // argued for an asbestos investigation. Both types keep the noun they are
  // really known by ("asbestos", "footpath", "trip").
  'hazard', 'hazards', 'hazardous',
]);

/**
 * Ordinary public-place nouns: the words a resident uses to say WHERE the
 * problem is. The seed half of the place vocabulary — the other half is derived
 * from the council's own catalogue by `settingTerms()`.
 *
 * The membership test is deliberately conservative. Every word here names
 * somewhere a person can stand; none of them names a fault, and none is the
 * only identifying word of a request type — a type whose subject IS one of
 * these places ("Park / Reserve Maintenance", "Bus Shelter Maintenance") is
 * still chosen, because a venue match yields only to a problem match and there
 * is none when the resident named nothing but the place.
 *
 * Three words are deliberately ABSENT although they are arguably places:
 * "footpath", "path" and "walkway". They are the whole identity of Footpath
 * Maintenance, and a lifted or cracked footpath is a footpath job even when the
 * sentence also names a tree; treating them as settings would hand those
 * requests to Tree Maintenance. "Street" and "road" ARE here, because no type is
 * identified by them alone — the roads types are identified by "pothole",
 * "kerb", "sign" and "lighting", and "the tree has fallen across the road" is a
 * tree job.
 *
 * Another group is absent for a different reason, and the difference matters.
 * "place", "land", "premises", "property", "space", "area", "site" and "zone"
 * are places if anything is, and they are in GENERIC_TERMS rather than here: a
 * place word YIELDS and never disqualifies, so as place words they would have
 * gone on letting "Something is not right near my place." choose Public Place
 * Bin, and "there are bees on the land at 2 Worth Street" choose Overgrown
 * Vegetation on Council Land, there being nothing else in either sentence to
 * yield to. See the note on them above GENERIC_TERMS.
 */
export const PLACE_TERMS: ReadonlySet<string> = new Set([
  'park', 'parkland', 'reserve', 'oval', 'sportsground', 'showground', 'playground', 'garden',
  'carpark', 'laneway', 'lane', 'alley', 'alleyway', 'plaza', 'mall', 'arcade', 'precinct',
  'foreshore', 'beach', 'wharf', 'jetty', 'boatramp', 'pool', 'library', 'hall', 'amenities',
  'toilet', 'restroom', 'shelter', 'bridge', 'underpass', 'overpass', 'tunnel', 'subway',
  'roundabout', 'intersection', 'median', 'verge', 'cemetery', 'depot', 'stop', 'station',
  'wall', 'corner', 'entrance', 'courtyard', 'street', 'road', 'roadway',
  // A nature strip IS a verge, and "verge" was already here while the words a
  // NSW resident actually uses for it were not: "a deceased animal is on the
  // nature strip" was Overgrown Vegetation on Council Land, because "Nature
  // strip" is one of that type's synonyms and counted as a problem word.
  // Listing "strip" is enough, because `settingTerms()` promotes "nature" on
  // its own: a word standing in front of a place names a kind of that place.
  'strip',
]);

/** Split a catalogue field (a name, or a comma-separated synonym list) into the
 *  separate PHRASES a person would recognise: "Park / Reserve Maintenance"
 *  is two ideas, "Bus shelter, Bus stop" is two synonyms. */
export function catalogPhrases(field: string | null | undefined): string[] {
  return String(field || '')
    .split(/[,;/|\n]+|\s[-–—]\s|(?<=[a-z])-(?=[A-Z])/)
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The comparable word tokens of one phrase, in order. */
export function phraseWords(phrase: string): string[] {
  return String(phrase || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
}

/** One key per concept, so a singular and its plural are the same word.
 *  ("Parks & Reserves" the category and "Park" the synonym are one idea, and
 *  used to score twice for it.) */
/* ---- OFFENCE WORDS -----------------------------------------------------------
 *
 * The words a resident uses to say that something was done UNLAWFULLY, as
 * opposed to that something is broken.
 *
 * This class exists because of one report and it is worth stating in full.
 * **"illegal tree removal" was answered, confidently, with Tree Maintenance /
 * Pruning**, and so were "unauthorised tree removal", "the street trees have
 * been vandalised", "my neighbour poisoned a council tree" and Illegal Tree
 * Removal/Vandalism's own name. This council treats felling a tree without
 * consent as an OFFENCE and hears it at the counter. Every one of those
 * residents was filed into the pruning queue with nothing said, which is the bee
 * swarm answered with Overgrown Vegetation all over again.
 *
 * Two attempts to fix it by comparing what each reading could ACCOUNT FOR both
 * worked on the trees and both independently sent "there is flooding in my
 * street" to no type at all instead of to Blocked Drain or Stormwater Pit. That
 * failure is worse than the one being fixed and the suite says so in words:
 * being turned away from a form you are entitled to use is worse than the defect
 * being fixed. The reason those attempts could not tell the two cases apart is
 * that both are a counter-only type and a lodgeable type arguing about the same
 * subject, and any rule built on "who accounts for more of the sentence" fires
 * on both. Stormwater Run-Off really does own the word "flooding" that Blocked
 * Drain does not.
 *
 * What separates them is not arithmetic, it is what the resident SAID. "Illegal
 * tree removal" asserts that somebody did something they were not allowed to do.
 * "There is flooding in my street" asserts that water is somewhere. A council
 * hears the first at the counter because it may end in a penalty notice and
 * because who reported it is part of the evidence; it hears the second as a job.
 *
 * So the rule reads the sentence for that assertion, and the vocabulary is
 * deliberately SMALL and about legality alone. No word here names a thing, a
 * place or a fault; every word here says "without permission". That is what
 * keeps it from touching an ordinary report: none of these appears in "flooding
 * in my street", "loud music from the premises next door", "fallen tree branch"
 * or "the tree needs pruning".
 *
 * Note what is NOT here. "Dumped" is not an offence word, even though illegal
 * dumping is an offence, because Illegal Dumping is a type residents MAY lodge
 * and the word is how they lodge it. "Removal" is not here either: it is a fault
 * word in GENERIC_TERMS and it is in Dead Animal Removal's own name. The test is
 * not "does this word appear in an offence type's name" but "does a person using
 * this word mean that a rule was broken".
 *
 * Stems, because "vandalised", "vandalising" and "vandalism" are one claim, and
 * `stemKey` is what the matcher compares. */
export const OFFENCE_TERMS: ReadonlySet<string> = new Set([
  'illegal', 'illegally', 'illicit',
  'unlawful', 'unlawfully',
  'unauthorised', 'unauthorized', 'unapproved', 'unpermitted', 'unlicensed',
  'vandal', 'vandals', 'vandalism', 'vandalise', 'vandalised', 'vandalising',
  'vandalize', 'vandalized', 'vandalizing',
  'poison', 'poisoned', 'poisoning',
  'ringbark', 'ringbarked', 'ringbarking',
  'deliberately', 'wilful', 'wilfully', 'willful', 'willfully', 'malicious', 'maliciously',
  'trespass', 'trespassing',
].map((w) => stemKey(w)));

/** Did the resident say that a rule was broken? Compared against the stemmed
 *  tokens of what they actually wrote, never against an expansion: an offence is
 *  an assertion a person makes, and no rewrite of ours gets to make it for them. */
export function saidOffence(writtenStems: Iterable<string>): boolean {
  for (const w of writtenStems) if (OFFENCE_TERMS.has(stemKey(w))) return true;
  return false;
}

export function stemKey(word: string): string {
  const w = String(word || '').toLowerCase();
  return w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w;
}

/**
 * The place vocabulary in force for one council's catalogue: the seed lexicon,
 * plus the words the catalogue itself uses to BUILD a place out of one.
 *
 * English compounds put the modifier first and the head noun last, so the word
 * immediately in front of a known place is naming a KIND of that place: a CAR
 * park is a park, a BUS shelter is a shelter, a SKATE park is a park. Those
 * qualifiers are therefore places too — which is how "car" and "bus" are
 * recognised here without being written down, and how a council that adds
 * "Skate Park Maintenance" with the synonyms "Skate park, Skate bowl" gets
 * "skate" treated as a setting with nobody editing this file.
 *
 * ANCHORING ON A PLACE IS THE WHOLE POINT, and it is a correction. An earlier
 * version of this promoted any word that led two catalogue phrases, which swept
 * in every adjective the catalogue happens to use — "abandoned" (Abandoned car,
 * Abandoned vehicle), "dead" (Dead animal, Dead dog), "missed", "spray". Those
 * are the opposite of settings: they name the problem. Treating them as places
 * left "an abandoned car has been dumped outside 9 Poplar Avenue" with no
 * problem word for Abandoned Vehicles at all, and Illegal Dumping took it (a
 * regression db/potholetest.js and db/portaltest.js both caught). Requiring a
 * place to stand next to keeps the growth in one direction: only a place can
 * make another word a place, so a fault word can never become one.
 *
 * The pass is deliberately single rather than run to a fixed point, for the same
 * reason — "car" becomes a place because it stands in front of the SEED word
 * "park" in "Car park surface", and nothing then makes "dumped" a place for
 * standing in front of "car" in "Dumped car".
 *
 * Being wrong about an adjective here costs nothing, which is why one occurrence
 * is enough: "Dark street" makes "dark" a place word, and a place word can only
 * ever yield. It is being wrong in the other direction — a problem word demoted
 * to a place — that loses requests, and that is what the anchor prevents.
 *
 * @param identityFields every type's NAME and SYNONYMS — the fields a match
 *   against is treated as strong. Descriptions are deliberately excluded: they
 *   are prose, and prose is full of incidental compounds.
 */
export function standaloneTerms(identityFields: Iterable<string | null | undefined>): Set<string> {
  const out = new Set<string>();
  for (const field of identityFields) {
    for (const phrase of catalogPhrases(field)) {
      const words = phraseWords(phrase);
      if (words.length === 1) out.add(stemKey(words[0]));
    }
  }
  return out;
}

export function settingTerms(identityFields: Iterable<string | null | undefined>): Set<string> {
  const seed = new Set<string>();
  for (const w of PLACE_TERMS) seed.add(stemKey(w));
  const fields = [...identityFields];
  // Words the catalogue offers ON THEIR OWN as a whole name or synonym. Those
  // are identities, not modifiers, and are never promoted: "Car" is a synonym of
  // Abandoned Vehicles in its own right, so however often "car park" appears
  // elsewhere, "car" has to keep naming a car — otherwise "an abandoned car has
  // been dumped outside 9 Poplar Avenue" loses the one word that tells it apart
  // from Illegal Dumping. A car park is a place; the word "car" is not.
  const standalone = standaloneTerms(fields);
  const out = new Set<string>(seed);
  for (const field of fields) {
    for (const phrase of catalogPhrases(field)) {
      const words = phraseWords(phrase);
      for (let i = 1; i < words.length; i++) {
        // A word standing immediately in front of a place names a kind of it.
        const lead = stemKey(words[i - 1]);
        if (seed.has(stemKey(words[i])) && !standalone.has(lead)) out.add(lead);
      }
    }
  }
  return out;
}

/** Is this catalogue word a PLACE word rather than a problem word? */
export function isSettingTerm(term: string, settings: ReadonlySet<string>): boolean {
  return settings.has(stemKey(term));
}

/**
 * SUBJECT words: the third class, and the one that produced the worst answer
 * this catalogue has given. **"a dog attacked my child" was routed to a dead
 * animal collection.**
 *
 * GENERIC_TERMS is the FAULT word ("broken" is not a bin). PLACE_TERMS is the
 * WHERE word ("park" is not a park-maintenance job). This is the WHAT-IT-IS-
 * ABOUT word: the noun naming the subject that several types share, and differ
 * over only in what has gone wrong with it. "Dog" belongs to Dog Barking, to Dog
 * Attack / Menacing and to Stray / Roaming Animal, and it sat inside Dead Animal
 * Removal's synonym "Dead dog" as well. It cannot possibly choose between them.
 * All it says is that the request concerns a dog, and every one of those types
 * already knew that.
 *
 * So it is treated exactly as a place word is, for exactly the same reason and
 * with exactly the same safety: it still SCORES and still makes its type
 * eligible, so a resident who names only the subject ("there is a dog in the
 * reserve") still gets a dog type; it simply cannot argue for one of them over
 * another. And when the subject word is ALL a lodgeable type matched, that type
 * now has no problem evidence at all, which is precisely the condition the
 * referral in PortalService already tests: the app names Dog Attack / Menacing
 * and tells the resident to phone, instead of offering to collect a dead animal.
 *
 * WHY IT WILL NOT ROT, which is the same promise settingTerms() makes: nothing
 * here names a type. The words are counted off whatever catalogue the council
 * has configured, so a council that adds four cat types gets "cat" treated this
 * way, and one that has a single dog type keeps "dog" as a problem word because
 * there is nothing for it to fail to choose between.
 *
 * WHY THREE AND NOT TWO. Two types sharing a word are usually one service split
 * in half, and the shared word is genuinely what both are about: Noise Pollution
 * - residential and Noise Pollution - industry/commercial share "noise", and a
 * resident who writes "there is a lot of noise from next door" has named the
 * problem, not merely the subject area. Demote at two and that sentence would
 * have no problem word left and would be referred away from a form she is
 * entitled to use, which is the worse failure. Three or more types sharing a
 * word means the word names a whole area of council business ("bin", "illegal",
 * "pollution", "dog") inside which several genuinely different services live.
 *
 * @param identitiesByType one entry per request type, holding that type's own
 *   NAME and SYNONYMS. Descriptions are excluded for the reason settingTerms()
 *   gives: they are prose, and prose repeats words for no reason.
 */
export function sharedSubjectTerms(
  identitiesByType: ReadonlyArray<ReadonlyArray<string | null | undefined>>,
  min = 3,
): Set<string> {
  const seenIn = new Map<string, number>();
  for (const fields of identitiesByType) {
    // Once per TYPE, not once per mention: "Stray dog", "Roaming dog" and
    // "Wandering dog" are one type saying "dog" three times, which is not three
    // types sharing it.
    const own = new Set<string>();
    for (const field of fields) for (const phrase of catalogPhrases(field)) for (const w of phraseWords(phrase)) own.add(stemKey(w));
    for (const key of own) seenIn.set(key, (seenIn.get(key) || 0) + 1);
  }
  const out = new Set<string>();
  for (const [key, types] of seenIn) if (types >= min) out.add(key);
  return out;
}

/**
 * A SYNONYM IS A PHRASE, AND IT MATCHES AS ONE.
 *
 * The third failure of the same family, and the worst of them: **"a dog
 * attacked my child" was routed to Dead Animal Removal**. That type's synonyms
 * include "Dead dog", and both classifiers split a synonym list on commas and
 * then split each entry into loose words, so "dog" became an identity word of
 * Dead Animal Removal in its own right, at full synonym weight, exactly as if
 * the catalogue had listed the bare word "Dog". Every dog sentence in the
 * language reached a dead-animal collection.
 *
 * The identifying word of "Dead dog" is "dead". "Dog" is the modifier, and it is
 * shared with three other types (Dog Barking, Dog Attack / Menacing, Stray /
 * Roaming Animal) that are about a LIVE dog. A modifier that another matter owns
 * is not evidence for this one.
 *
 * So a multi-word synonym now vouches for its words only when the resident used
 * ALL of them. The words still SCORE exactly as before, because a partial
 * agreement is still weak evidence; they simply stop being able, on their own,
 * to make a type eligible or to count as the problem the resident named. Order
 * is not required: "the bin is overflowing" satisfies "Overflowing bin".
 *
 * WHY SYNONYMS AND NOT NAMES. A synonym list is a list of the exact phrases
 * residents type, so requiring the whole phrase is simply reading it as written.
 * A NAME is the council's own label for a service and nobody types it whole:
 * "Blocked Drain or Stormwater Pit" is reached by the single word "stormwater",
 * and "Roads Maintenance-Pothole/Road surface repair" by "pothole". Gate a name
 * this way and those requests stop being lodgeable at all, which is a far worse
 * fault than the one being fixed. Names stay loose; the place and generic
 * vocabularies above are what keep THEM honest.
 *
 * EVERY word of the phrase is required, generic fault words included, and that
 * detail is the difference between fixing this and only appearing to. Dropping
 * them looked tidier, since a generic word vouches for nothing anyway, but it
 * let "Lost dog" reduce to a requirement of one word: "lost" is in
 * GENERIC_TERMS, so all that was left to ask for was "dog". The synonym then
 * behaved exactly like the bare "Dog" the catalogue seed had just removed, and
 * Stray / Roaming Animal went on being a candidate for "a dog attacked my
 * child". A phrase is required as written. Only stop words are dropped, because
 * they are thrown away on the resident's side too and could never be satisfied:
 * "Bin not collected" asks for "bin" and "collected".
 *
 * What a phrase GRANTS is narrower than what it requires: a generic word never
 * becomes an identity term, so "Bin damaged" is recognised by "bin" once the
 * resident has written both words, and never by "damaged".
 *
 * @param stop the caller's stop-word set. The two classifiers keep their own,
 *   and a word one of them ignores must not become a requirement it can never
 *   satisfy.
 * @returns one entry per synonym phrase: `requires`, every word that must be
 *   present, and `grants`, the words the phrase then vouches for.
 */
export interface IdentityPhrase {
  /** Every word of the phrase, all of which the resident must have used. */
  readonly requires: readonly string[];
  /** The words this phrase then vouches for as identity terms. */
  readonly grants: readonly string[];
  /**
   * The words of the phrase that were dropped from `grants` as generic fault
   * words. Empty for a phrase that has none.
   *
   * A PHRASE IS EMPTIED WHEN ITS ONLY SURVIVOR IS A WORD SEVERAL TYPES SHARE,
   * and that is how a dog attack reached a barking queue. **"there is a
   * dangerous dog next door" was answered with Dog Barking.** The catalogue
   * lists "Dangerous dog" as a synonym of Dog Attack / Menacing, the resident
   * wrote both of its words, and the phrase still vouched for nothing usable:
   * "dangerous" was stripped here as a generic fault word, leaving "dog", which
   * four types share and which `sharedSubjectTerms()` therefore demotes. The
   * type the phrase exists to identify finished with no problem evidence at all,
   * and the barking type, matched on the very same "dog", won on total score.
   *
   * Stripping a generic word is right for a word STANDING ALONE: "dangerous" on
   * its own says a thing is a risk and never what the thing is, which is the
   * whole of the GENERIC_TERMS argument. It is wrong INSIDE A PHRASE the
   * resident wrote in full, because there the generic word is the only part
   * saying what has gone wrong: a dangerous dog is not a kind of dog, it is what
   * the dog is doing. The same shape empties "New bin" to "bin" (so a request
   * for an extra bin could not be told from a report of a broken one) and "Bin
   * stolen" to "bin".
   *
   * So the words are reported rather than silently dropped, and a caller that
   * finds a fully-matched phrase left with nothing but demoted words can count
   * the phrase itself as the problem the resident named. `grants` is unchanged,
   * so a generic word still never becomes an identity term on its own.
   */
  readonly generic: readonly string[];
}
export function identityPhrases(field: string | null | undefined, stop: ReadonlySet<string>): IdentityPhrase[] {
  const out: IdentityPhrase[] = [];
  for (const phrase of catalogPhrases(field)) {
    const requires = phraseWords(phrase).filter((w) => !stop.has(w));
    if (!requires.length) continue;
    const grants = requires.filter((w) => !GENERIC_TERMS.has(w));
    if (!grants.length) continue;
    out.push({ requires, grants, generic: requires.filter((w) => GENERIC_TERMS.has(w)) });
  }
  return out;
}

/**
 * The other forms of a word a resident wrote, so an inflected verb reaches the
 * plain noun the catalogue lists.
 *
 * Stemming was a single trailing "s", which is fine for nouns and useless for
 * verbs: "attacked" never reached the synonym "Attack", so in "a dog attacked my
 * child" the one word that named the problem was worth nothing and the whole
 * sentence turned on "dog". The same hole swallowed "tagged" (Graffiti's "Tag"),
 * "sprayed" ("Spray paint") and "flooding" ("Flood").
 *
 * Deliberately crude, and safe because it is crude in one direction only. It
 * ADDS candidate forms to the resident's side; a wrong one ("reserved" offering
 * "reserve") can at worst make a type eligible on a word class the place and
 * generic rules already govern, while a missing one loses the request. Both
 * spellings of the stem are offered ("damaged" gives "damag" and "damage")
 * rather than guessing which the catalogue used.
 *
 * WITH ONE EXCEPTION, because "crude in one direction only" stopped being true
 * at the "-es" rule. **The word "rates" reached Vermin or Pest Complaint.** A
 * resident asking about their rates notice was offered a rat infestation, on the
 * strength of "rates" minus "es". The other two rules cut a suffix that only
 * ever IS a suffix, so the worst they produce is a non-word that matches
 * nothing; "-es" cut two letters off the end of an ordinary noun and landed on a
 * DIFFERENT ordinary noun, which then matched a real synonym at full weight.
 *
 * The guard is the actual spelling rule rather than a list of words to dodge.
 * English writes the plural (and the third-person verb) as "-es" only where a
 * bare "-s" could not be said: after a sibilant or an affricate (s, x, z, ch,
 * sh), and after the "y" that has already become "i". So "branches" gives
 * "branch", "boxes" gives "box", "bushes" gives "bush" and "ditches" gives
 * "ditch", all of which the catalogue uses; while "rates", "gates", "holes",
 * "poles", "pipes" and "bites" keep their "e", because the plain "-s" rule above
 * already handles them ("rates" gives "rate") and nothing is lost. A stop list
 * of words not to stem would have had to grow by one word per customer report;
 * this cannot be wrong about a word it has never seen.
 */
export function verbStems(word: string): string[] {
  const w = String(word || '').toLowerCase();
  const out: string[] = [];
  if (w.length > 4 && w.endsWith('ed')) { out.push(w.slice(0, -2)); out.push(w.slice(0, -1)); }
  if (w.length > 5 && w.endsWith('ing')) { out.push(w.slice(0, -3)); out.push(`${w.slice(0, -3)}e`); }
  if (w.length > 4 && w.endsWith('es')) {
    const stem = w.slice(0, -2);
    // Only where "-es" is genuinely the ending: after a sibilant or affricate,
    // or after an "i" that was a "y" ("gullies" -> "gully" is reached as
    // "gulli"). See the note above: "rates" must never become "rat".
    if (/(?:s|x|z|ch|sh|i)$/.test(stem)) out.push(stem);
  }
  return out;
}
