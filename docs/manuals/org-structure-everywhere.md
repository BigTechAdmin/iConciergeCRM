# The Org Structure in Service Requests and Procurement: user manual

Build 48 makes Service Requests use the Org Structure set up in People & Payroll, and nothing else. A request type's Directorate, Department, Section and Team come from its Responsible Officer's position. Every request carries that place in the Org Structure. The dashboards, filters, lists, breakdowns, visibility, teams and escalations all follow it. Requisitions and purchase orders are approved up the same Org Structure.

The Division, Department, Section and Team lists that Service Requests used to keep for themselves are no longer shown or used. Nothing that was recorded against them has been deleted.

## Getting there

- **People & Payroll**, **Org Structure**: the units, levels, positions and managers everything below follows.
- **Service Requests**, **Manage Request Types**: open a type, then **SLA & Routing**, for the **Responsible Officer** and the Org Structure fields.
- **Service Requests**, **Manage Request Types**: tick several types, then the bulk action **Set the Responsible Officer**.
- **Service Requests**, **Dashboard**: one filter per level of the Org Structure.
- **Service Requests**, **Search**: the **Department** and **Officer** columns, and **Directorate**, **Section** and **Team** under **Columns**.
- **Service Requests**, **Service Request Statistics**: **Breakdown by Directorate**, **Department** and **Section**.
- **Service Requests**, **Service Levels and Escalation**: the **Escalation** rules.
- **Administration**, **Users**, **Action groups**: each team's Org Structure unit.
- **Procurement**, **Requisitions**, **Purchase Orders** and **Settings**.

## Everyday tasks

### Placing a request type in the Org Structure

1. Open the request type and go to **SLA & Routing**.
2. Search for the **Responsible Officer** and choose them. Only staff with a position in the Org Structure are offered.
3. The Directorate, Department, Section and Team fill in from where their position sits. They are read-only.
4. Save. The type's open requests move with it, and the officer's email becomes the responsible email.

To place many types at once, tick them in **Manage Request Types** and choose **Set the Responsible Officer**. The confirmation lists what will change before anything is saved.

### Who has a request

A new request is routed as before: by the routing rules, then by the team's method. If nobody has it after that, it goes to the type's Responsible Officer, and the history says so. The **Officer** column shows whoever has the request now. **Assign to me** and **Reallocate** still move it to someone else.

### Reading the dashboard by the Org Structure

1. Choose a Directorate. The board answers for it and every unit under it.
2. Choose a Department, Section or Team to narrow it further. Each list only offers the units under the level chosen above it.
3. Press a bar in the **by Department** card to scope the board to that department.
4. Clear a level from its chip, or choose **Show the whole Org Structure**.

### Escalation rules

1. In **Service Levels and Escalation**, under **Escalation**, give the rule a name.
2. Choose a request type, a unit of the Org Structure, or both. A unit takes in every unit under it.
3. Leave **Tell the managers above, by the Org Structure** ticked. At a breach the officer's manager and the manager of the request's unit are told. When it escalates, the manager above them is told.
4. Add emails only for people outside the Org Structure who should also be told.

### Teams

1. In **Action groups**, open the team and choose its **Org Structure unit**.
2. The people who hold positions in that unit become its members, and stay in step with it.

### Requisitions and purchase orders

1. A requisition is for the unit you sit in unless you choose another unit of the Org Structure.
2. A submitted requisition goes to Approvals, up the Org Structure, to the first position whose purchase limit covers it.
3. On a draft purchase order, press **Send for approval**. It goes up the Org Structure from the person who raised it, to the first position whose purchase limit covers it. The order shows who has it.
4. When it is approved in Approvals, the order is approved. If it waits too long it is escalated to the next level, as the Purchase approval path sets.

## Rules the system enforces

- Service Requests read only the Org Structure in People & Payroll. A unit from the old Service Requests lists is refused for a team or an escalation rule.
- A Responsible Officer must hold a position (or a placement) in the Org Structure.
- A type's units cannot be typed. They follow the Responsible Officer, or the team's unit when there is no officer.
- When an officer's position moves in the Org Structure, their request types and those types' open requests follow within ten minutes. Finalised requests keep where they were.
- With visibility switched on, an officer sees their own requests and the ones they created. A people leader also sees requests allocated to people who report up to them. The manager of a unit sees every request in that unit and below it. Administrators see all.
- An escalation rule that was limited to an old Service Requests unit with no link to the Org Structure has been switched off until its unit is chosen again.
- A purchase order can be in Approvals only once at a time. Approving it directly in Procurement withdraws the waiting request.

## For administrators

- The levels are named as People & Payroll names them (Org Structure levels). Renaming a level renames it on the Service Requests screens too.
- A request type with no Responsible Officer and no team unit has no place in the Org Structure. Its requests show no Department until one is set.
- The workbook loaders take a **Responsible Officer** column for request types, and an **Org Structure Unit Code** column for action groups. The old **Service Request Departments** sheet still loads for older files, but nothing reads it.
- Procurement Settings turns sending purchase orders through Approvals on and off. Requisitions through Approvals was switched on by this build.
- The reporting view **org_structure_unit** gives each unit with its directorate, department, section and team, for queries that join a request's **structure_unit_id**.

## Frequently asked questions

**Q: Where did the old Division and Team lists go?**
A: They are no longer shown or used. Service Requests take their units from the Org Structure in People & Payroll. The old records are kept but not read.

**Q: Why is the Department blank on some requests?**
A: Their request type has no Responsible Officer and its team has no Org Structure unit. Set a Responsible Officer on the type, one at a time or with the bulk action.

**Q: Can I change a type's Department by hand?**
A: No. It follows the Responsible Officer's position. Choose another officer, or move the position in People & Payroll.

**Q: What happens when someone changes position?**
A: Their request types, and the open requests of those types, move to the new unit within ten minutes. Finalised requests keep where they were.

**Q: Why does a request now show an officer when it used to show none?**
A: When nobody in the team takes a request, it now goes to the type's Responsible Officer, so somebody always has it.

**Q: Who is told when a request breaches its service level?**
A: The officer, their manager and the manager of the request's unit in the Org Structure, plus any emails on the rule. On escalation, the manager above them.

**Q: Does a manager see requests allocated to people outside their unit?**
A: Yes, when the request belongs to their unit. The request's unit comes from its type's Responsible Officer, so a department manager sees every request of their department's types.

**Q: Who approves a purchase order sent for approval?**
A: The first position above the person who raised it, in the Org Structure, whose purchase limit covers the order. Over the second-approval amount, a second request goes up from the first approver.
