# Reporting a problem

Build `report-2026-10-21f`

You asked whether LGERP has everything Snap Send Solve does, and for the
functionality and the interface to be improved where it needs it.

I read their site and their help centre properly rather than working from
memory, then audited the resident reporting flow here against it. This delivery
is the reporting flow itself. The gap list is at the end, including the two
things I would push back on rather than copy.

## Where you already matched them, or beat them

Worth saying first, because it is most of the list.

**Duplicate detection is there, and it is more careful than theirs.** When a
resident links to someone else's report, LGERP shows the type, the status, the
date and how many people have reported it, and never the other reporter's name.
The address is replaced by a relative phrase: "At this location", "Next door",
"A few doors away", "About 60 m away". Snap Send Solve shows the photo, the
location and the timestamp of the matched request.

**Per-type custom questions, the status timeline, and notifications** across
in-app, email, SMS, web push and native push, with a preference centre, are all
there. Theirs consolidates updates into a timeline too; yours has had one.

**The AI does more than theirs.** Snap Send Solve suggests two incident types
from a photo and a description. LGERP resolves the type, extracts and completes
the **address**, polishes the description while keeping the original, and falls
back to an on-device matcher when no model is configured.

## What this delivery changes

### One photograph became five

Theirs allows five and tells people to send a close-up plus a wide shot. LGERP
stored exactly one on the resident path, so a resident wanting to show both the
pothole and the street it is in had to lodge the report and then comment on it.

Five now, in **the order the resident chose them**, which is the part that is
easy to get wrong. That order is their explanation of the problem, and ordered by
upload time alone, five files written inside the same second came back in
whatever order the index felt like. It is stored as a sequence and asserted.

A sixth is **refused, not truncated**. A resident whose sixth photograph was
silently dropped would not know which one went missing, and the one they cared
about is as likely as any to be the one at the end.

### The photograph places the report

This is Snap Send Solve's actual trick, and the reason a report there takes three
taps. A resident photographing a pothole is standing next to it, and their phone
already wrote that position into the file. Asking them to type the address
afterwards is asking for something they have already given us.

So the GPS tags are read out of the photograph and the report is placed from
them. Two decisions inside that are worth stating:

- **A photograph taken overseas does not place the report.** It is the everyday
  mistake, not an attack: a holiday photo still in the camera roll, attached to a
  report about the street outside. Putting the work order in Fiji would be worse
  than not placing it, and nudging it to the nearest kerb would be worse still,
  because it would look right.
- **The resident is shown what was read and can change it.** A photograph taken
  at home and uploaded later would otherwise put a report about a park outside
  somebody's front door, and the one person who can tell the difference is the
  person who took it.

### Pick the spot on a map (build 33)

Beside **Use my location**, **Pick the spot on a map** opens a map (OpenStreetMap) at the council's map centre, or at the place already chosen. The resident drags the map, or taps, until the pin is on the problem and presses **Use this spot**. The point is then named exactly as Use my location names one: matched to the nearest property in the council's register and shown for the resident to confirm, or kept as a point when no property is close. The request stores the coordinates (marked as placed on a map) and, when the council's register still names it as the nearest, the property.

### "Use my location", and the council's own register as the geocoder

The resident can also press a button. What comes back is turned into an address
by **the council's own street and property register**, and that is a deliberate
refusal of the obvious answer for three reasons, in increasing order of weight:

1. **This product is delivered offline.** The staff map already loads Leaflet
   from the internet and already carries a written-down defect about councils
   whose firewall blocks it. Putting a resident's ability to report a pothole
   behind the same dependency would be a worse version of a problem somebody has
   already been bitten by.
2. A resident's position is personal information, and sending it to a third
   party so they can tell us the name of our own street is a disclosure with
   nothing to show for it.
3. **It is more accurate.** A geocoder returns a string. The register returns a
   **property**: a parcel, with an assessment, an owner, a street and a history.
   "12 Kentucky Street" as text tells a crew where to go. The property tells the
   system which asset, which ratepayer, which previous reports and which earlier
   repair.

The failure it must not have is confident nonsense, so there is a hard radius,
the distance comes back with the answer, and beyond the radius the answer is
honestly nothing: "The council's records do not cover this spot, so please
describe where it is." A fix two kilometres from the nearest known parcel is a
paddock, a lake or another council's area, and answering with the nearest address
anyway would put a work order on an innocent ratepayer's parcel.

### Every coordinate carries where it came from

Not administrative tidiness. A coordinate is only as good as its origin, and the
four are not interchangeable:

| | |
|---|---|
| Read from the photo the resident took | Usually the best available. Also the one that can be wrong in a specific way. |
| The resident pressed "use my location" | Right now, where they are now, which is not always where the problem is. |
| The centre of the property in the register | Exact to the parcel and no better, which for a pothole outside number 12 is exactly good enough. |
| Placed by an officer | The most authoritative, and the only one a person checked. |

A crew sent to a point deserves to know which of those it was, and a hotspot
report that treats forty parcel centroids as forty sightings is measuring the
register rather than the street. The staff screen prints the sentence, not the
stored code, and says so when a position is too rough to dispatch from.

Each photograph also keeps its own position and date. It costs three columns and
it answers the question an officer actually asks about a report that looks wrong:
five pictures taken four hundred metres apart are somebody reporting a street,
and one dated two years ago is a picture of something that has probably been
fixed.

### The type picker can be searched

The API has supported a type search for a long time and nothing asked. The app
showed a plain radio list of every type, which is unusable at the seventy-plus
incident types the City of Perth runs. There is now a filter box once a list
passes eight options, matching on a substring anywhere in the name rather than a
prefix, because a resident looking for "overhanging branches" types "branch" and
the type is called "Tree, Overhanging Branches". When nothing matches it says so
rather than showing an empty box.

A threshold rather than a per-screen setting, because the alternative is thirty
call sites deciding and the one that needed it was the one that did not have it.

## What I found that was already wrong

**Not one of the ten demo properties had coordinates.** `property.geometry` was
empty for every row, which meant that on a fresh install:

- the duplicate check's **radius** predicate had never run. It offers three ways
  for two reports to be near each other, and the third needs coordinates, so on
  a demo install it silently matched nothing. The code was right and had nothing
  to be right about.
- reverse geocoding would have answered "the council's records do not cover this
  spot" everywhere in the council.
- the backfill that puts ten years of existing requests on the map by taking the
  coordinates of the property they were lodged against had nothing to copy.

The ten demo properties now carry their real approximate positions, with two in
Armidale deliberately close together and the rest spread, so the duplicate radius
is demonstrable in both directions. A code path nothing exercises is a code path
that is wrong without anybody finding out.

## What the ratchets caught

Two, and both are the mechanism working.

**A coordinate is an address with more decimal places.** Adding latitude and
longitude to the register made the privacy rule a live question rather than a
theoretical one. A resident who corroborates someone else's report is shown "At
this location" instead of an address, precisely so that tapping "I have this
problem too" does not reveal where a stranger lives. Six decimal places would
have been a **more** precise address than the one being withheld. The
de-identifier builds its result from an allow-list, so the fields were already
absent by default, but the security suite asserts the exact field set and made me
declare them as nulled rather than leave them merely missing. They are now named
in both places, because "it is absent because the allow-list is an allow-list" is
the kind of safety that survives exactly until somebody adds a spread.

**Every resident-reachable route has to be classified.** The new reverse-geocode
endpoint failed the census until it was entered in the coverage table with its
reasoning: it reads the council's own address register, which is on every
letterbox in the area, returns nothing about any person, and takes a coordinate
rather than a record id, so there is no identifier to substitute.

## What was checked

A new suite, `db/snapreporttest.js`, **73 checks, green**.

Twenty of them are the EXIF reader, and they are the reason the suite builds its
own JPEGs byte by byte. That parser reads offsets out of a file somebody uploaded
and then uses them to read more of that file, which is the whole shape of the
risk. So the fixtures are then broken in twelve ways: an offset past the end of
the segment, a directory claiming forty thousand entries, a GPS directory
pointing back at the one that pointed to it, a rational with a zero denominator,
a fix at zero/zero, a reference letter that is neither north nor south, a
truncated file, and both byte orders. Every one has to come back as the same
answer, and never as a throw, because a resident whose phone writes odd EXIF must
still be able to report a pothole.

The rest:

- **Five photographs, in order**, proven by fetching each link and checking they
  serve different pictures in the right sequence. Five identical links would have
  satisfied a count.
- **The placement rules**, in all four combinations: a geotag places a report, a
  geotag from overseas does not, "use my location" outranks a geotag because it
  is a statement rather than an inference, and a linked property outranks both.
- **The geocoder's honesty**: standing on a property it names it, far from
  anything it invents nothing, a position that is not a point on the earth is
  refused, and it needs a resident session.
- **The privacy boundary**, end to end: a second resident corroborates the first
  one's report and gets no coordinates, no photographs and no count, in the
  detail view and in the list.
- **Nothing the old app did has stopped working**, which matters more here than
  usual: the resident app is a PWA, and a service worker can serve a resident
  yesterday's bundle for days. A report sent the old way, with a single `image`
  field, still lodges, stores exactly one photograph rather than two, and is
  still placed from it.
- **The limit is one number in two places that agree**, compared against each
  other rather than each against a literal, so the screen cannot promise what the
  server refuses.

The release gate is green across all 107 suites with no failures.

## The rest of the gap list

Still to do, in the order I would do them.

**The external authority.** Nothing in LGERP names Sydney Water, Ausgrid,
Transport for NSW, Telstra or NBN. "Who owns this problem" is the entire premise
of Snap Send Solve, and a council's answer today is a hardcoded sentence saying
"phone the council". This is the biggest remaining gap and the most
differentiating: a council needs to hand a resident a correct referral with that
authority's own contact details, and staff need to reassign a request that
arrived at the wrong authority.

**Cancel, and ask for an update.** A lodged report cannot be cancelled or
chased. Theirs has both, and a "nudge" needs to mean something on the staff side
rather than being a second comment.

**A map and a heatmap for staff.** The register has charts and filters but no
map. The coordinates this delivery captures are what make a hotspot view
possible, which is what a council uses to find the street that generates forty
reports a year.

**QR codes on assets**, so scanning a code on a bin, a playground or a
streetlight reports that asset. **An embeddable web form** for the council's own
website, which the payment-frame work has already built the pattern for. **A
field crew view** of assigned jobs.

### Two I would not copy without discussing them

**A public feed of residents' reports is a privacy decision, not a feature.**
Theirs needs an AI moderator to blur faces, personal information and distressing
images before anything goes public, and even then it is publishing what residents
told the council. If you want it, the moderation has to come first, it should be
off by default and per request type, and the council should have to turn it on
deliberately. I would rather raise it than quietly build it.

**Anonymous reporting** cuts against the rest of this product's design. Every
portal read and write is scoped to the signed-in resident, which is what makes
the privacy guarantees enforceable rather than aspirational. Snap Send Solve does
not offer it either, as it happens: their own help centre says reports are not
anonymous. The useful half of it is lodging without an **account**, which is what
the embeddable web form would give you, and that is worth building.
