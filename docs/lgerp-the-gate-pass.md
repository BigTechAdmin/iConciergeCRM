# LGERP, the gate pass

Build `the-gate-pass-2026-10-01c`.

A green suite proves one of two things and does not say which: that the product is right, or that the assertion stopped looking. This pass finds out the only way it can be found out, by breaking the product on purpose, one guarantee at a time, and watching whether the suite that claims to protect it goes red.

**Sixteen guarantees were broken. Twelve were caught. Four were not, and all four are now closed and proven.** The pass itself ships as a tool, so it can be run again rather than remembered.

---

## 1. The two sentences this product is built on

### A resident must never reach the staff surface

This half is in excellent shape, and it is worth saying how well.

Making the staff session store accept a resident's token, which is the realistic shape of this regression, lights up **28 assertions**. An expired resident session is caught. A resident's photo ticket presented where the staff download ticket is read opens nothing, and that claim is falsified rather than asserted: the same sweep driven with a real staff ticket opens 715 routes, so the green tick means the sweep can see.

**But the staff side of session validity was tested by nothing.** Two mutations, both of which left every suite in the gate green:

- An **expired staff session kept working**. I removed the expiry condition from the staff session lookup and nothing noticed.
- A **deactivated officer's session kept working**. I removed the active check and nothing noticed.

The product does both correctly today. What was missing was anything that would tell you if that stopped being true, and this is the question a council asks on an ordinary Tuesday rather than in a penetration test: when somebody leaves, or is suspended, or simply goes home, does their session actually stop?

Every pass on this system has asked whether a resident can get in. Nobody had asked whether an officer stays in after they should be out.

### A resident must never see another resident's information

Well covered. Treating every property as the signed-in resident's lights up **16 assertions**, naming the exact disclosures it would cause: lodging a request at somebody else's address, taking out a permit on their house, booking a bulky waste collection that publishes their street address to every signed-in resident. A resident reading another's request, rate account, venue booking or waste booking is caught in each case, as is a former owner keeping the new owner's rates after settlement, and a councillor reading a committee's closed session they are not a member of.

**One gap, of a different kind.** A resident could edit a **live** request rather than only their own draft, and nothing caught it.

That is a records rule rather than a privacy one, and for a council it is just as serious. A lodged request is the record of what was reported. An officer has read it, categorised it, raised an order against it and perhaps attended. A resident who can still rewrite its description, its type, its location and its intake answers after the fact can change what the council was asked to do, after it has done it, and the file shows no sign of the original.

---

## 2. The hole in the shipped artefact

The resident boundary suite reads the prebuilt resident app to prove no staff path survives into what a council actually serves. That is the right idea: it is a claim about the bytes rather than about the intention.

It read the JavaScript bundle and not the page that loads it. A staff API path written into `dist/index.html` passed the whole section.

That page is not an innocent wrapper. It is where `serve.cjs` injects the council's own configuration at serve time, the API address included, and it is served to every resident before a line of the bundle runs. A staff path reaching it through a bad configuration, a stale build or somebody's hand is the same leak as one in the bundle, arriving by a door nothing was watching. It now reads every text file the app ships, and asserts that the page is among them.

---

## 3. Three mistakes the harness made, and what they cost

The pass caught itself three times before it caught the product, and each one is worth recording because each is the same class of error the exercise exists to find.

**It checked that it had put the product back, against the wrong reference.** It hashed the files as it found them and confirmed at the end that they were unchanged. That checks consistency, not correctness. An accidental second run left one mutation applied; the next run took the already-broken file as its reference, reported the tree byte-identical at the end, and was perfectly right and completely useless. For a whole run the product was broken and the harness said so to nobody. The reference is now a forced clean build from source, which is the one state on the machine that is known good.

**The first repair did not repair it.** `tsc` is incremental and compares source timestamps, so a compiled file changed behind its back is one it happily leaves alone. The mutation survived a rebuild. The rebuild is now `rm -rf dist` first.

**It had no control.** A mutation counted as caught whenever the suite was red for any reason, including one that was already there. That mattered immediately: a development server left running from earlier in the session made the security suite report **sixteen false failures**, which would have made every mutation measured against it meaningless, and three mutations were briefly recorded as caught on the strength of failures that had nothing to do with them. Every suite is now run once unmutated first and whatever fails then is subtracted, the restore is verified after **every** mutation rather than once at the end, the run stops dead if one ever fails, and stray servers are stopped before each suite.

---

## 4. What ships

`db/gatepass.cjs` and `db/gatepass-catalogue.cjs`. Sixteen mutations, each naming the guarantee it breaks and the suite that is supposed to notice, with the four that were blind recorded by name. It is deliberately not part of `testall.js`: it mutates the compiled product and runs a whole suite per mutation, so it costs about twenty minutes and it writes to the tree. It is a tool you run on purpose.

```
node db/gatepass.cjs                 # the whole catalogue
node db/gatepass.cjs p8-draft-only-edit
```

The rule for adding one is written at the top of the catalogue:

> Write the mutation first and watch it come back NOT CAUGHT, then write the assertion, then watch the same mutation come back CAUGHT. An assertion written before a failing mutation is an assertion nobody has ever seen fail, which is the state this whole file exists to get out of.

The extension is `.cjs` on purpose and not only for the module system: `db/routecoveragetest.js` walks `db/*.js` and credits every API path a suite file names as a path the gate addresses. A tool quoting a route would quietly mark it as covered.

---

## 5. The four assertions that close the holes

Each was written after watching its mutation pass, and each was then confirmed to catch it.

| | Where | What it now refuses |
|---|---|---|
| p8 | `db/portaltest.js` | A resident editing a live request of their own, with the lodged row checked afterwards so the refusal means something |
| s1 | `db/authtest.js` | An expired staff session, aged in the table because it cannot be aged over HTTP |
| s2 | `db/authtest.js` | A deactivated officer's existing session, with the account reactivated afterwards to prove the refusal was about the account and not the token |
| r2 | `db/residentboundarytest.js` | A staff API path anywhere in the shipped resident app, the page included |

Each proves the door still opens as well as that it closes. A refusal on its own would pass against an endpoint that had simply stopped working, which is the commonest way a guard assertion goes wrong, so the draft edit, the fresh session and the resident paths are all asserted alongside.

---

## 6. Suites and packaging

Gate green: **82 suites, 0 failures, 9,885 individual checks**. Resident portal 644, access control 493, security 427, resident boundary 25.

Packaged and verified from a clean extract by re-hashing every shipped file against the manifest that travels inside the zip. Every one matches. I confirmed in the extract that all four new assertions and both gate pass files are in the package.

A correction to this section as it was first written: it quoted a content identity, and the identity it quoted was not the one the delivered package carried. That is the exact failure the identity scheme exists to prevent, arriving through the one door the scheme cannot watch, which is a person typing it into prose. The identity is written by packaging, so a document that quotes it is stale the moment the document itself changes. Read it from `build-id.json` inside the zip, or from `/api/health`, and never from a document.

When you unzip it, `http://localhost:3000/health` should say `the-gate-pass-2026-10-01c`. If it says anything else the old server window is still running: close it fully before restarting.

---

## 7. What this does and does not tell you

It tells you that twelve of the sixteen guarantees in the catalogue are genuinely defended, and that four were not and now are.

It does not tell you that the gate is complete. Sixteen mutations is a sample, chosen by me, of the regressions I thought plausible, and a mutation nobody writes is a hole nobody finds. The catalogue exists so the sample can grow: the next time somebody is uneasy about a guarantee, the honest move is to add it there and watch what happens, rather than to read the code and feel reassured.

It also does not change the largest item on the register, which is not a code item at all. Every suite in this gate was written by me, against code written by me, and this pass was designed by me as well. It is a much better instrument than it was this morning. It is still one person checking their own work.
