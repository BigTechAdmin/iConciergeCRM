# The retry that could not happen

Build `the-retry-that-could-not-happen-2026-10-14b`

You asked for a sweep across everything now that multi-factor authentication is
in, and for anything found along the way to be fixed without weakening privacy
or security. Both apps were swept, the three identity flows were driven in a
real browser for the first time, and the sweep found one defect that every API
test in this product was incapable of noticing.

## The one that matters

**A resident could not actually set up a direct debit.** Not "it was awkward":
it could not be done at all, and the same was true of changing the sign-in email
address.

Here is the sequence, which is correct at every step until the last one.

1. The resident fills in the direct debit form and presses the button.
2. The session has been open a while, so the server refuses it with "confirm it
   is you before you set up or change a direct debit", and marks the refusal as
   answerable.
3. The app puts up the password box rather than printing the message, which is
   the whole design.
4. The resident types their password. The session is elevated. The app sends the
   request again.
5. **The same request. Byte for byte.** Which is exactly the shape both
   idempotency layers are built to recognise as a double tap.

So the retry went out under the key the first attempt had used, and the server
replayed the 403 it had stored three seconds earlier without ever running the
handler. The prompt reappeared. The resident confirmed again. And again.

It passed every test in `portaltest` because the API is right: ask it twice with
two keys and it behaves perfectly. It took driving the screens in a browser to
see it, which is the argument for the harness described further down.

### What was actually wrong, and what changed

Two things, and both had to be fixed because either one alone can resurrect the
other.

**The server was storing every 4xx as a deterministic rejection.** The reasoning
written beside it was that a request which failed once will always fail, so the
client should be told without the handler running again. That is true of a
malformed body and exactly wrong for the refusals whose entire purpose is to say
"do this one thing and send it again": a 403 asking for a step-up, a 401 asking
for a sign-in, a 409 saying something was in the way, a 429 saying slow down.
Those four are no longer stored. Releasing the key for them is safe in the way
that matters, because a write that was refused created nothing for a second run
to duplicate. Every other 4xx is still stored, so a genuinely malformed replay
is still answered without touching the database.

**And the stored body was being rebuilt as `{ message }`,** which threw away
every other field a refusal carries. One of those is now load-bearing: a 403
that says `stepUpRequired` is what tells the app to ask for the password rather
than print the message as an error. A replay that dropped it turned an
answerable question into a dead end. The handler's own response is now stored.

**The client was holding its key across a refusal.** The replay window exists so
a double tap cannot create two records, and a refused write created none. Both
apps now forget the signature when a write is refused, so the next identical
attempt mints a fresh key.

It is a regression check in `portaltest` now, with a companion assertion that a
genuinely malformed write is still remembered and still answered without
re-running, so nobody "fixes" this later by caching nothing at all.

## Four more, all in the new identity code

**The resident's own sign-ins were never recorded.** Migration 0295 created the
event table because nothing in this product had ever recorded a resident's
sign-ins, lock-outs or password changes, and then nothing on the sign-in path
wrote a row. So the Sign-in & Security screen was telling residents to look for
a sign-in that was not them, over a list that could not contain one. Sign-ins,
refused attempts, lock-outs, sign-outs and password changes now record, through
one funnel so that a resident with a second factor and one without produce the
same history rather than the protected account saying least.

**A session was issued without re-checking the account.** A sign-in challenge is
good for five minutes, and the first half of a sign-in refuses a locked account,
a deactivated account and one whose customer record has been merged away. The
second half skipped all three, so an officer who deactivated an account while
the resident was reaching for their phone would have watched the sign-in succeed
anyway. It re-reads the account, because the point is that it may have changed.

**The screen explained how to change the sign-in address and gave no way to do
it.** There is now a control, gated by the step-up like the API always was, and
it keeps the design the migration describes: the code goes to the new address
while the account keeps the old one, so a mistyped address cannot lock anybody
out.

**Changing that address did not end the other sessions,** while changing a
password does. The argument is stronger here, not weaker: the address an account
signs in with is where its recovery goes, so changing it is the act somebody
taking an account over performs, and a resident who changes it because they
think someone else has been in their account must not leave that session live
for a fortnight. The device making the change stays signed in.

**And one piece of honesty.** The step-up's list of what it protects is shown to
the resident, and it carried "change your two-factor settings" while nothing
anywhere gated on it. Turning two-factor on is deliberately ungated, because
asking somebody to prove themselves before they may protect their account is a
reason not to bother; turning it off takes the password in the request, which is
stronger than a step-up and immediate rather than a ten-minute window. The
entry is gone. A screen that says something is protected by a thing that does
not protect it is worse than saying nothing.

## What the sweeps measured

| | |
|---|---|
| Resident screens | 31, across two roles |
| Staff screens | 301 |
| Destinations unreachable | 0 |
| Clipped content | none in either app |
| Another resident's details, anywhere | none |

### The resident sweep could not see two screens

Its claim is "every resident screen". What it walked was every MENU destination,
which is not the same list, and a screen reached by pressing a button on another
screen was invisible to it: not measured, not scanned, and not reported as
missing. A sweep that cannot see a screen reports a clean run over it.

That stopped being abstract when Sign-in & Security arrived, because that screen
shows the resident's email address, whether their second factor is on and their
own sign-in history, which makes it the most sensitive screen in the resident
app. Change Password had always been in the same position. Both are now walked
and both are asserted to have been reached, so a renamed button fails the sweep
rather than quietly shrinking it.

### Truncation is not the same fault as clipping

The staff sweep reported ten regions of unreachable content. All ten were
one-line cells that end in an ellipsis and carry the whole string in their own
tooltip, which is a design: it says it has been shortened and hands the reader
the rest. What the sweep exists to catch is text cut with no sign that it was
cut and no way to see the remainder, which is what once stranded fourteen steps
of the setup wizard.

Both probes now tell them apart, narrowly: the ellipsis must be real, the
tooltip must exist, and it must contain the text being shortened. Never on the
vertical axis, because there is no such thing as a vertical ellipsis telling you
what you missed. The exemption is printed rather than applied silently, so it
can be argued with, and the resident app exempts nothing at all because
react-native-web renders no tooltips.

## A new harness: the three flows, in a browser

`db/shot-identity-sweep.mjs`, run by hand like the other two.

`portaltest` proves the API, and the assertions the second factor stands on are
all negative ones: a password alone no longer returns a session, a challenge is
not a bearer token, a code cannot be replayed, a recovery code is spent after
one use. None of that says a resident can turn two-factor on. A screen that
never draws the key, a code box never shown, a prompt that takes the typed form
with it, a recovery-code list that scrolls off the bottom of a phone: every one
of those leaves the suite green and the feature unusable, and two of them would
lose somebody their account.

So it drives the whole thing at a phone viewport against the real PWA build:
confirm the address with a code that only exists in the database, turn on a
second factor and read the key off the screen, sign in with it, be refused for a
wrong one, get back in with a recovery code, meet the step-up over a filled-in
form and carry on afterwards with everything still typed, and change the sign-in
address. Forty-three checks. Every screen it draws is scanned for the other
resident's name, address and email, including the ones with no list on them,
which are the ones nobody thinks to check.

It also prints every refusal the app met, with its body. A browser harness that
can only see the screen reports "the prompt is still there" and leaves you
guessing whether the request was refused, never sent, or sent with an empty box.
That list is what found the defect at the top of this document.

## One usability change worth mentioning

Enrolment now offers to hand the key straight to the authenticator app on the
phone, and prints it in groups of four when it is typed by hand instead. It is a
thirty-two character key being copied between two apps, which is where enrolment
is actually lost. The link is offered rather than relied on: on a desktop
browser, or a phone with no authenticator installed, nothing opens, so the key
stays on the screen above it and a refusal to open says so.
