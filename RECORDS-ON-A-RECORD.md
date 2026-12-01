# Seeing a record's classification and disposal, on the record

**For records officers.** You have mapped a service request type (or an application type, or a
whole register) to a classification and a disposal class. This page is how you check it, on an
actual record, and what every field on that screen means.

> ### The short version
> Open the record and click the **Records** tab. It names the **classification** (where the record
> files in the scheme), the **disposal class** (how long it is then kept), where that decision came
> from, and what every document on the file is sentenced under.
>
> If a document says **"Will be ..."** rather than a date, the mapping has reached it and the
> sentencing pass has not applied it yet. That is normal for records that were already on the file
> when you made the mapping. Nothing is lost and nothing needs doing.

---

## 1. Make the mapping

**Administration → Records Mapping.**

1. Choose the register in the toolbar at the top of the grid (for example **Service request**).
2. Find the record type in the list and open it. The **Unmapped** count at the top of the screen
   is your work list, and it is a link into the work.
3. Choose the **records classification** (the thesaurus term, for example `450.17.02 Inspections
   and investigations`). The **retention schedule class** fills in from it (`FA450-17.02`), because
   the two are two ends of one join. Choosing the schedule class first works the same way in
   reverse.
4. Before you save, the form tells you in English what you are deciding, and **how many documents
   already filed this will re-sentence**. If any of them would be kept for less time than they are
   now, the save is refused until you tick the confirmation. Nothing is written on a refusal, not
   the mapping and not a single sentence.
5. Save.

The grid's **Records** column shows how many records of each type the mapping affects, so you can
see the weight of a decision before and after you make it.

The same form appears in **Set Up Your Council → Records**, and it saves through the same route
with the same shortening gate. There is only one mapping path in the product.

---

## 2. See it on a record

**Service Requests → open a request → the Records tab.**

**Planning → open an application → Records** (in the sub-tab rail on the left, under *Outcome &
links*).

Both are two clicks from the register, and the tab is called **Records** in both places.

On the request's **Details** tab, under the documents list, there is also a link reading *"How this
request is classified and how long it is kept"* which takes you to the same tab.

---

## 3. What the Records tab says, field by field

### The headline

> **450.17.02 Inspections and investigations · destroy 7 years after Completed Date**

One line, in English, because a class number is not something you can check against a legal
instrument and a sentence is. Under it, the same decision split into its two halves:

| Field | What it is |
|---|---|
| **Classification** | Where the record files in the scheme: the thesaurus term and its number. Reads **"None (sentenced straight against the retention schedule)"** where your council sentences without a classification scheme, which is a valid way to run it and not a gap to fill in. |
| **Disposal class** | The retention schedule class behind it, and its title. This is what decides how long the record is kept and what happens at the end. |

Where a class has more than one trigger ("25 years after Date of Birth, or 7 years after
Termination Date, whichever is later"), every leg is printed, whole. You will never see one leg of
a multi-trigger class shown as though it were the rule.

### Where the decision came from

The line under the headline says which of four things answered, and they are not the same fact:

- **This record type is mapped to it**: somebody decided, for this type.
- **The register is mapped to it, this record type has no mapping of its own**: the register
  default caught it. There is work to do.
- **The register is mapped to it, these records have no type to map separately**: for registers
  with no record types at all (a rate assessment, a customer file), this *is* the decision.
- **Nothing is mapped yet**, and the line then reads *"Map it in ..."* and names the screen.

It then names the screen the decision is set on, so you can get from a record back to the mapping
that decided it.

### Sentenced by its outcome

On a development application only, and only once an outcome is recorded. FA450 classes
applications by what happened to them (refused, approved subdivision, lapsed), so once the outcome
is known that is the governing class and the mapping above it is where the file started. This
panel is drawn above the mapping for that reason, and it names the rule that decided it.

### The documents

A line first: how many documents are on the file, how many inherit the classification, how many
were filed elsewhere by hand, and how many are not sentenced yet. Then a row for each document.

| Column | What it means |
|---|---|
| **Document** | The file name. Under it, where the document is if it has left for an EDRMS. **Sent** and **captured** are deliberately different sentences: a document written into the drop folder has left, it has not arrived. |
| **Filed under** | The class the document carries, and the retention in English. **"Will be destroy 7 years after ..."** means the mapping reaches this document and the sentencing pass has not applied it yet. **"Not sentenced yet"** means nothing will sentence it as things stand. **"Not described yet"** means the document has no records description at all, so the classification map has nothing to key on. |
| **How** | **Inherited**: it has the record's class. **Will inherit**: it will, once the pass runs. **Set by hand**: a records officer deliberately filed it elsewhere, and hovering names them. |
| **Due** | The destruction or transfer date. **Awaiting trigger** means the class runs from an event LGERP has not been told about (a Date Closed, an Expiry Date); use **Record the date...** on the row to say when it happened. |

---

## 4. "I mapped the type and the record still says nothing is sentenced"

This is the normal state, briefly, and the screen now says so plainly.

Saving a mapping does not reach into the disposal register and sentence every document already on
the file at that instant. A catch-up pass does that, on the ordinary maintenance tick. In between,
the record shows the new classification at the top, and each affected document reads
**"Will be ..."** with **Will inherit** beside it, and the summary line says *"1 will inherit it
once the next records pass runs"*.

Nothing needs doing. When the pass has run, the same rows read **Inherited** with a due date, and
the summary counts them as inheriting.

Two things the screen deliberately will not do in the meantime:

- It will not count a promise as a sentence. A document waiting for the pass is still counted as
  unsentenced, so a council cannot read an afternoon of mapping as finished work.
- It will not promise a class that would never be applied. A classification pointed at a heading,
  or at a class the council has switched off, produces no promise at all, because the pass would
  refuse that class anyway.

**Record the date...** is not offered on a document showing "Will be ...". There is no sentence for
the date to be written into yet; the button comes back once the pass has run.

---

## 5. Filing one document somewhere else

One document on an otherwise ordinary record genuinely can belong elsewhere: a single piece of
legal advice on a service request. On the Records tab, use **File elsewhere...** on that row.

- It is recorded as a **manual** sentence with your name, the date and your reason, because "the
  map did it" and "a records officer decided" are not the same evidence at audit.
- It **cannot shorten a retention on one click**. If the class you choose keeps the document for
  less time than the one it is on, or if the two cannot be compared at all, the change is reported
  and nothing is written until you confirm. This is the same comparison used when a superseded
  authority is replaced and when a type's mapping changes, not a third opinion.
- A later change to the record type's mapping **does not undo it**. Use **Remove the override** to
  put the document back on the mapping, which the dialog warns may be a shorter retention.

---

## 6. Where else this appears

Every register that can hold documents shows each document's classification and retention in its
own documents list, in the **Filed under** column, in the same words as the Records tab.

The full record-level panel (the headline, the provenance, the override and the trigger date) is
on the **service request** and the **development application**. On the other registers, use
**Administration → Records Mapping** for the decision and the register's documents list for what
each document carries.

---

## 7. Who can see and do what

| | Permission |
|---|---|
| Read the classification on a record | `disposal.view`, **or** the view permission of the module the record belongs to. A planning officer can read what their own application is filed as. |
| Read Administration → Records Mapping | `disposal.view`. The shipped Records Manager role holds this and does not need `admin.config`. |
| Save a mapping | `admin.config`. |
| File one document elsewhere | `admin.config`. |
| Record a trigger date | `disposal.edit`. Ordinary records work, deliberately not `admin.config`. |

An officer holding none of these does not see the panel at all. That is a permission boundary, not
an error, so nothing is drawn rather than a message.
