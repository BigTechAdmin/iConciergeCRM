# Process Mapping: user manual

Process Mapping is where the council keeps a register of its business processes, draws a map of how each one works, and uses those maps to answer practical questions: who owns this process, when was it last reviewed, which records does it create, what happens if it stops, is anyone approving beyond their delegation, and which pieces of work are late. Process owners, business improvement staff, records managers and business continuity coordinators use it most, and any officer can be asked to complete a step in a live run.

## Getting there

Open **Process Mapping** in the left menu. It has six screens:

- **Process Register**: every process the council has mapped, with its owner, criticality and review date.
- **Service Reviews**: reviews in progress across the whole register, and maps that have gone stale.
- **Records Created**: which processes create records under which records class.
- **Business Continuity**: what the council cannot stop doing, and what it depends on.
- **Delegation Check**: every approval step on a published map, checked against the approver's delegation.
- **Live Runs**: processes running right now, and steps that are past their time.

Clicking a process anywhere in the module opens it in a panel with its own tabs: **Overview**, **The map**, **Records**, **Continuity**, **Reviews** and **Runs**.

## Everyday tasks

### Find a process

1. Open **Process Mapping**, then **Process Register**.
2. Type part of the name or purpose into the filter box under the **Process** column heading.
3. To narrow further, choose a level in the **Criticality** column filter (Critical, High, Medium or Low).
4. Click the row to open the process.

The tiles above the register show how many processes there are, how many are critical, how many are overdue for review or due within 60 days, how many have no owner or are not classified, and how many delegation issues exist. Click **Processes**, **Critical** or **Review overdue** to filter the register to those processes.

### Map a new process

1. On **Process Register**, click **Map a process**.
2. Enter the **Name** (required) and, optionally, a one sentence **Purpose**.
3. Choose the **Criticality** and how often it should be reviewed in **Review every (months)**.
4. If you want a head start, describe how the work is done in **Draft the map with AI (optional)**, or click **Upload the procedure (Word or text)** to load an existing procedure.
5. Click **Create** (or **Create and draft the map** if you entered a description), then **Open it**.

A draft version is created with a start step and an end step. Nobody else can see the draft until it is published.

### Build the map

1. Open the process and go to **The map**.
2. If there is no draft, click **Start a new draft** (or **Go to the draft** if one already exists).
3. Under **Lanes**, type a name into **Add a lane** and click **Add**. Choose the lane kind (role, position, unit, system, external or customer).
4. Under **Steps**, click **Add a step**. Use the up and down arrow buttons to put steps in order, and the cross to delete one.
5. Click a step to edit it: its **Name**, **Kind** (start, task, decision, approval, wait, system, subprocess or end), **Lane**, **What happens**, **Work (minutes)** and **Elapsed (minutes)**.
6. For an approval step, fill in **Approval up to** and **Delegation basis** so the Delegation Check can test it.
7. Under **What follows this step**, use **Add a step after this one…** to join steps together. For a decision, type the condition for each branch.
8. Under **Records this step touches**, enter the **Record name**, what the step does with it and its classification number, then click **Add**.

The diagram redraws itself from the order of the steps, so there is nothing to drag. If you can edit, the **Draft this map with AI** panel can draft or redraw the steps from a description, and **Suggest the records with AI** proposes records for each step. The class number is always looked up in the council's loaded disposal authorities, never invented.

### Publish a version

1. On **The map**, look at the check results above the diagram. A red box lists problems that would leave a reader stuck. An amber box lists findings about the process itself.
2. Fix the red problems and click **Re-check**.
3. Click **Publish this version**.
4. Enter **What changed in this version?** and click **Publish**.

The published version shows the label "This is the version the council reads". To change it later, start a new draft.

### Export a map

1. Open the process and go to **The map**.
2. In the **Export** bar, choose **PDF**, **SVG**, **Excel** or **BPMN**.
3. For BPMN, click **Download the BPMN file**. For PDF, choose "Save as PDF" as the printer.

You can also download the whole register with the **Excel** or **CSV** buttons beside **Map a process**. The download uses the filters you have set.

### Record continuity details

1. Open the process and go to **Continuity**.
2. Click **Edit continuity** and enter **Tolerable outage (hrs)**, **Recovery target (hrs)**, **Data loss tolerance (hrs)**, **Minimum staff**, **Peak period** and **Manual workaround**. Click **Save**.
3. Under **What this process depends on**, choose the kind, enter what it depends on, the provider, an alternative and a tolerance in hours, then click **Add**. Tick single point of failure where it applies.

### Run a service review

1. Go to **Service Reviews** and click **+ Start a service review**, then choose the process. (Or open the process and use the **Reviews** tab.)
2. Click **Start a service review**, enter **What is being reviewed** and click **Start it**.
3. Open the review. Set its **Status**, choose the **Current state (baseline)** and **Future state (target)** versions, and fill in **Scope**, **Findings**, **Decisions, including what was decided against** and **Benefit, in the council's words**.
4. Click **Save review**.

When both a baseline and a target are chosen, the review shows the difference in steps, handoffs, rework and work time per run, and hours a year where the volume is recorded. **Draft the future state** can produce a proposed map from a review's findings, as a draft only.

### Start and advance a live run

1. Open the process and go to **Runs**.
2. Click **Start a run**.
3. Open the run. Under **What is with someone now**, add a **Note (optional)** and click **Done**. At a decision, click the branch that applies.
4. The **Every step** table shows who did what and when.

## Rules the system enforces

- A process needs a name. The review cycle must be at least one month.
- A process can have only one draft at a time. A published version cannot be edited; take a new draft instead.
- A map cannot be published while it has problems such as: no steps, no start step, more than one start step, no end step, a step with nothing after it that is not an end step, an end step that continues, a decision with only one way out, a step that cannot be reached from the start, or a step with no route to an end.
- Findings (for example a step with no lane, an approval with no position named, or no step that creates a record) do not stop publishing.
- Publishing needs a note saying what changed.
- Nothing can run until a version is published. A run starts on the published version.
- A step with more than one way out must be completed by choosing one.
- A process with runs still going cannot be retired. Retiring needs a reason.
- The AI never publishes anything. It only ever produces drafts.

## For administrators

Access is set per role in **Administration**, **Users & Roles**, under **Process Mapping (register, maps, reviews, runs)**. Reading needs the module's read access. Separate ticks control **Publish a map as what the council does**, **Run a service review and record findings**, **Start and advance a live run of a process**, and **Retire a process, and attach one to a register**. The **Retire** button appears on **Overview** only for those who can retire.

The AI drafting features use the council's AI settings. If the AI service does not answer, nothing is changed.

## Frequently asked questions

**Q:** Why is the Publish this version button greyed out?
A: The map has at least one problem listed in the red box above it. Fix each one, click **Re-check**, and the button becomes available.

**Q:** I published a map and now need to fix a typo. How?
A: Click **Start a new draft** on **The map**, make the change, and publish the draft. The published version never changes under the people reading it.

**Q:** Can other staff see my draft?
A: Nothing is visible to the rest of the council until the map is published. The council reads the published version.

**Q:** What does "Nobody" in the Owner column mean?
A: No owner position is recorded for the process. The register counts these in the **With no owner** tile so they can be followed up.

**Q:** The Delegation Check says "Beyond delegation". What does that mean?
A: The approval step's **Approval up to** amount is more than the named position's delegation. "No approver named" means the step has an amount but no position, and "No amount stated" means no limit was entered on the step.

**Q:** Why does my process say "Not classified"?
A: No function or activity (classification number) has been entered on **Overview**. Without one, a records search cannot find the process.

**Q:** Will the amber findings stop me publishing?
A: No. Findings describe something about the work itself. A map that records something wrong with the process is doing its job.

**Q:** Where do I see runs that are running late?
A: **Live Runs** lists every step past its time at the top, with how many hours late it is and who it is with.

**Q:** I cannot retire a process. Why?
A: Either you do not hold the retire permission, or runs of the process are still going. Finish or cancel them first.

**Q:** Can I export the map for use in Visio?
A: Yes. Use **SVG**, which stays sharp at any size and can be edited in Visio, Illustrator or Inkscape, or **BPMN** for process modelling tools.

## Related

- [Disposal and Holds](disposal.md)
- [Audit Trail](audit.md)
- [Reports, Forms and the Builders](lowcode.md)
- [Administration](administration.md)
