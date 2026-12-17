// Builds docs/Kenzol-Website-Guide.docx: the employee guide, with annotated screenshots.
const fs = require("fs");
const path = require("path");
const {
  AlignmentType, BorderStyle, Document, Footer, Header, HeadingLevel, ImageRun, LevelFormat, Packer,
  PageBreak, PageNumber, Paragraph, ShadingType, Table, TableCell, TableOfContents, TableRow, TextRun, WidthType
} = require("docx");

const [, , SHOTS, LOGO, OUT] = process.argv;
const sizes = JSON.parse(fs.readFileSync(path.join(SHOTS, "sizes.json"), "utf8"));

const ORANGE = "D9711A";
const INK = "1D1E21";
const MUTED = "6B6E75";
const SOFT = "FBF3EA";
const LINE = "E6E5E1";
const FONT = "Arial";
const CONTENT = 9026; // A4 width minus 1" margins, in DXA
const CONTENT_PX = 600; // the same width in pixels at 96 dpi

let figure = 0;

const run = (text, opts = {}) => new TextRun({ text, font: FONT, ...opts });
// Text with **bold** parts.
function rich(text, opts = {}) {
  return text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part) =>
    part.startsWith("**") ? run(part.slice(2, -2), { ...opts, bold: true }) : run(part, opts));
}
const p = (text, opts = {}) => new Paragraph({ children: rich(text), spacing: { after: 120, line: 300 }, ...opts });
const h1 = (text) => new Paragraph({ heading: HeadingLevel.HEADING_1, children: [run(text)], pageBreakBefore: true });
const h2 = (text) => new Paragraph({ heading: HeadingLevel.HEADING_2, children: [run(text)] });
const bullet = (text) => new Paragraph({ numbering: { reference: "bullets", level: 0 }, children: rich(text), spacing: { after: 80, line: 290 } });
let stepList = 0;
const stepsRef = () => `steps-${++stepList}`;
const step = (ref, text) => new Paragraph({ numbering: { reference: ref, level: 0 }, children: rich(text), spacing: { after: 90, line: 290 } });
function steps(lines) {
  const ref = stepsRef();
  return lines.map((line) => step(ref, line));
}

// A shaded note with an orange bar on the left.
function note(label, text) {
  return new Paragraph({
    children: [run(`${label}  `, { bold: true, color: ORANGE }), ...rich(text)],
    shading: { type: ShadingType.CLEAR, fill: SOFT, color: "auto" },
    border: { left: { style: BorderStyle.SINGLE, size: 24, color: ORANGE, space: 8 } },
    spacing: { before: 120, after: 200, line: 290 },
    indent: { left: 160, right: 160 }
  });
}

// A screenshot, scaled to the page, with its caption.
function picture(name, caption, widthPx = CONTENT_PX) {
  const [w, h] = sizes[name];
  const width = Math.min(widthPx, CONTENT_PX);
  const height = Math.round((h * width) / w);
  figure += 1;
  return [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { before: 120, after: 60 },
      children: [new ImageRun({
        type: "jpg",
        data: fs.readFileSync(path.join(SHOTS, `${name}.jpg`)),
        transformation: { width, height },
        altText: { title: caption, description: caption, name }
      })]
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 160 },
      children: [run(`Picture ${figure}: `, { bold: true, size: 18, color: MUTED }), run(caption, { size: 18, color: MUTED })]
    })
  ];
}

// The numbered markers on a picture, explained: orange number, then what it is.
function legend(items) {
  const badge = 560;
  const rows = items.map(([n, text]) => new TableRow({
    cantSplit: true,
    children: [
      new TableCell({
        width: { size: badge, type: WidthType.DXA },
        shading: { type: ShadingType.CLEAR, fill: ORANGE, color: "auto" },
        verticalAlign: "center",
        margins: { top: 60, bottom: 60, left: 60, right: 60 },
        children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [run(String(n), { bold: true, color: "FFFFFF", size: 22 })] })]
      }),
      new TableCell({
        width: { size: CONTENT - badge, type: WidthType.DXA },
        margins: { top: 70, bottom: 70, left: 160, right: 120 },
        children: [new Paragraph({ children: rich(text), spacing: { line: 280 } })]
      })
    ]
  }));
  const edge = { style: BorderStyle.SINGLE, size: 4, color: LINE };
  return [
    new Table({
      width: { size: CONTENT, type: WidthType.DXA },
      columnWidths: [badge, CONTENT - badge],
      borders: { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: edge, insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" } },
      rows
    }),
    new Paragraph({ spacing: { after: 160 }, children: [] })
  ];
}

// A simple two-column table with a header row.
function table(headers, rows, widths) {
  const edge = { style: BorderStyle.SINGLE, size: 4, color: LINE };
  const cell = (text, i, head) => new TableCell({
    width: { size: widths[i], type: WidthType.DXA },
    shading: head ? { type: ShadingType.CLEAR, fill: "F3F3F1", color: "auto" } : undefined,
    margins: { top: 70, bottom: 70, left: 120, right: 120 },
    children: [new Paragraph({ children: head ? [run(text, { bold: true })] : rich(text), spacing: { line: 280 } })]
  });
  return [
    new Table({
      width: { size: CONTENT, type: WidthType.DXA },
      columnWidths: widths,
      borders: { top: edge, bottom: edge, left: edge, right: edge, insideHorizontal: edge, insideVertical: edge },
      rows: [
        new TableRow({ tableHeader: true, children: headers.map((t, i) => cell(t, i, true)) }),
        ...rows.map((r) => new TableRow({ cantSplit: true, children: r.map((t, i) => cell(t, i, false)) }))
      ]
    }),
    new Paragraph({ spacing: { after: 160 }, children: [] })
  ];
}

/* ------------------------------------------------------------------ */
/* Content                                                             */
/* ------------------------------------------------------------------ */

const logo = fs.readFileSync(LOGO);
const cover = [
  new Paragraph({ spacing: { before: 1800, after: 400 }, alignment: AlignmentType.CENTER, children: [new ImageRun({ type: "png", data: logo, transformation: { width: 300, height: 172 }, altText: { title: "Kenzol", description: "Kenzol logo", name: "logo" } })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 160 }, children: [run("Kenzol Shipping Tracking", { bold: true, size: 52, color: INK })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 600 }, children: [run("How to use the website: a step-by-step guide for the team", { size: 28, color: ORANGE })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 120 }, children: [run("Written in simple language, with pictures that show exactly where to click.", { size: 22, color: MUTED })] }),
  new Paragraph({ alignment: AlignmentType.CENTER, children: [run("November 2026", { size: 22, color: MUTED })] }),
  new Paragraph({ children: [new PageBreak()] }),
  new Paragraph({ children: [run("Contents", { bold: true, size: 32, color: INK })], spacing: { after: 200 } }),
  new TableOfContents("Contents", { hyperlink: true, headingStyleRange: "1-2" }),
  note("How to read the pictures:", "every picture has orange boxes with a **number**. Under the picture, the same number tells you what that part does. Follow the numbers in order.")
];

const body = [
  // 1
  h1("1. What this website does"),
  p("The Kenzol Shipping Tracking website keeps our whole shipment register in one place. Everyone in the team sees the same, up-to-date information."),
  p("With it you can:"),
  bullet("**See every shipment** with its Exit No, BL number, agent, containers, ETA and cheque."),
  bullet("**Track a ship** by its Bill of Lading (BL) number and get the latest dates from the shipping line."),
  bullet("**Get reminders** when a ship is about to arrive, and when a cheque refund needs to be collected."),
  bullet("**Scan customs documents** so the website reads the details for you, instead of typing them."),
  bullet("**Keep every scanned document** in one folder, so you can open it again later."),
  h2("Words you will see"),
  ...table(["Word", "What it means"], [
    ["**BL** (Bill of Lading)", "The shipping line's document for a shipment. Its number is how we track the ship."],
    ["**ETA**", "Estimated Time of Arrival: the date the ship is expected at its destination."],
    ["**ETD**", "Estimated Time of Departure: the date the ship leaves."],
    ["**Exit No**", "The customs exit declaration number, for example 1-1-55-7-26-5098."],
    ["**EST no.**", "Our internal entry number."],
    ["**Telex**", "The telex release of the BL. It is Pending until the shipping line releases it."],
    ["**Cheque refund**", "The deposit cheque given to customs. We collect it back after the goods leave. A cheque is valid for 45 days."],
    ["**Register**", "The full table of all our shipments, like our old Excel sheet."]
  ], [2400, CONTENT - 2400]),

  // 2
  h1("2. Signing in"),
  p("Open the website link your manager gave you. You will see the sign-in page."),
  ...picture("01-login", "The sign-in page"),
  ...legend([
    [1, "Type your **username**."],
    [2, "Type your **password**."],
    [3, "Click **Sign in**."]
  ]),
  note("Wrong password?", "the box shakes and shows a red message. Check that Caps Lock is off and try again. After several wrong tries the website asks you to wait a few minutes."),
  h2("Your first sign-in"),
  p("The first time you sign in (or after an admin resets your password), the website asks you to **choose your own password**. Type the password you were given, then your new password twice. Use at least 10 characters."),
  ...picture("22-password", "Choosing or changing your password", 340),
  p("You can change your password at any time with the **key** button at the top right (see Picture 3, number 4)."),
  note("Forgot your password?", "ask an admin. They can set a temporary one for you from the Admin page."),

  // 3
  h1("3. Finding your way around"),
  p("Every page has the same frame: the menu on the left and a bar at the top."),
  ...picture("02-layout", "The menu and the top bar"),
  ...legend([
    [1, "**The menu.** Click a name to open that page: Dashboard, Track shipment, Shipping agents, Register, Scan document, Notification history and (for admins) Admin."],
    [2, "**The Kenzol logo.** Click it at any time to jump straight to **Track shipment**."],
    [3, "**The bell.** Your reminders. The orange number is how many you have not read yet. See chapter 5."],
    [4, "**The key.** Change your password."],
    [5, "**Sign out.** Always sign out on a shared computer."],
    [6, "**Collapse.** Folds the menu into a thin bar of icons to give the tables more room. Click again to open it."]
  ]),
  h2("Using the website on your phone"),
  p("The website works on a phone too. The menu is hidden to save space."),
  ...picture("27-phone", "The website on a phone", 260),
  ...legend([
    [1, "Tap the **three lines** to open the menu."],
    [2, "Tap the **bell** to see your reminders. They open across the full width of the screen."]
  ]),
  note("Tip:", "wide tables can be moved left and right with your finger."),

  // 4
  h1("4. The Dashboard"),
  p("The Dashboard is the main list of shipments. It opens first when you sign in."),
  ...picture("03-dashboard", "The Dashboard"),
  ...legend([
    [1, "**Quick filters.** Click one to show only those shipments: **All**, **Arriving in 15 days**, **Refunds due** (cheques to collect) or **Telex pending**. The number shows how many there are."],
    [2, "**Search.** Type a BL, EST, Exit No or agent name. The list filters as you type."],
    [3, "**A shipment.** Click any row to open its details and update it (see below)."],
    [4, "**Download .xlsx** saves the whole register as an Excel file."]
  ]),
  h2("Updating a shipment"),
  p("Click a row on the Dashboard. A panel opens on the right with all the details. At the bottom is the **Update** section:"),
  ...picture("04-update-panel", "The Update section of a shipment", 420),
  ...legend([
    [1, "**Cheque amount.** Type the deposit amount, for example 18200."],
    [2, "**Cheque issue date.** Usually filled in by scanning (chapter 9). Only type it if the cheque was written on a different day. The line under it shows when the refund reminder starts and when the cheque expires."],
    [3, "**Telex status.** Click **Released** when the telex is released. This changes every row with the same BL."],
    [4, "Tick **Payment received from consignee** when the customer has paid. This stops the arrival reminder."],
    [5, "Tick **Cheque refund received** when the cheque is back with us. This stops the refund reminder."],
    [6, "Click **Save changes**. Nothing is saved until you click it."]
  ]),
  note("Good to know:", "when someone else saves a change, your screen updates by itself within about 15 seconds. You never need to refresh the page."),

  // 5
  h1("5. Reminders (the bell)"),
  p("The website reminds you about two things. The bell at the top shows both, in two separate sections."),
  ...table(["Reminder", "When it appears", "When it goes away"], [
    ["**Shipping & ETA**", "15 days before the ship's ETA, and after the ETA if payment is still not received.", "When you tick **Payment received** for that BL."],
    ["**Cheque refunds**", "**30 days after the cheque is issued.** Example: cheque issued 1 November, reminder from 1 December.", "When you tick **Refund received** for that cheque."]
  ], [2000, 3700, CONTENT - 5700]),
  note("Remember:", "a cheque is valid for **45 days** from the day it is issued. The refund reminder starts at day 30, so you have about two weeks to collect it before it expires. Reminders for cheques close to expiry are shown in orange."),
  h2("Shipping & ETA reminders"),
  ...picture("19-bell", "The bell opened: Shipping & ETA section", 380),
  ...legend([
    [1, "The **section title** and how many reminders it has."],
    [2, "**The shipment.** Click it to open the shipment's details. The orange dot means you have not read it yet."],
    [3, "**Mark read** removes the orange dot (only for you)."],
    [4, "**Dismiss** hides the reminder (only for you). You can bring it back from Notification history."],
    [5, "**Payment received** marks the payment as received for everyone, and the reminder disappears."],
    [6, "**History** opens the Notification history page. **Mark all read** clears every orange dot."]
  ]),
  h2("Cheque refund reminders"),
  p("Scroll down inside the bell to see the cheque refunds."),
  ...picture("20-bell-refunds", "The Cheque refunds section", 380),
  ...legend([
    [1, "The **Cheque refunds** section."],
    [2, "When the cheque was issued and when it **expires**. If it says \"(declaration date)\", the cheque date has not been scanned yet, so the declaration date is used for now."],
    [3, "Click **Refund received** when the cheque is back with us."]
  ]),
  h2("Notification history"),
  p("Every reminder ever shown is kept on the **Notification history** page, again in two sections."),
  ...picture("21-history", "Notification history"),
  ...legend([
    [1, "Show **All**, only **Open**, only **Dismissed** or only **Resolved** (finished) reminders."],
    [2, "The **Shipping & ETA** section. Scroll down for the **Cheque refunds** section."],
    [3, "Buttons for each reminder: Mark read, Dismiss, **Restore** a dismissed one, or **Undo** a received tick that was clicked by mistake."]
  ]),

  // 6
  h1("6. Tracking a shipment"),
  p("Use **Track shipment** to get the latest information about a ship from the shipping line."),
  ...picture("05-track", "Track shipment"),
  ...legend([
    [1, "Type or paste the **BL number**."],
    [2, "Choose the **shipping line**, or leave it on **Auto-detect**."],
    [3, "Click **Track**. You see the route, the ship's events and the ETA. A small ship sails across the screen while the website asks the shipping line."],
    [4, "**Export, Import, Local / internal transfer** show the register split by type of shipment."]
  ]),
  note("Good to know:", "dates the shipping line has only planned are shown as **Planned**. A ship is only shown as **Arrived** when the shipping line confirms it."),

  // 7
  h1("7. Shipping agents"),
  p("The **Shipping agents** page shows every shipment handled by one agent."),
  p("Admins also see three buttons at the top of the page. **Add agent** puts a new agent on the list. **Edit agent** renames the selected agent (every register row that uses it changes too) or makes it inactive, so it can no longer be chosen on new entries. **Delete agent** removes it; if it is still on register rows, you first choose another agent to move those rows to."),
  ...picture("06-agents", "Shipping agents"),
  ...legend([
    [1, "Type part of an agent's name to find them."],
    [2, "Click an agent in the list."],
    [3, "All of that agent's shipments. Click a row to open it."]
  ]),

  // 8
  h1("8. The Register"),
  p("The **Register** is the complete table of all shipments, with every column. Use it to look things up, add new entries and correct mistakes."),
  ...picture("07-register", "The Register"),
  ...legend([
    [1, "**Add entry** adds a new shipment by hand."],
    [2, "**Sync BL** fills a shipment's details from the shipping line (see 8.5)."],
    [3, "**Search every column** at once."],
    [4, "**Columns** chooses which columns you see."],
    [5, "**Filters**, one box under each column heading (see 8.1)."],
    [6, "**Click any row** to see all of its details (see 8.3)."],
    [7, "How many rows are shown, and the **total cheque amount** of those rows."]
  ]),
  note("Sorting:", "click a column heading to sort by it. Click again to reverse the order, and a third time to go back to newest first."),
  h2("8.1 Filtering the Register"),
  p("Every column has its own filter box. Columns with a few fixed values (like Type, Line, Refund or Payment) have a drop-down list. The others filter as you type. For dates you can type a month, for example **Oct 2026**."),
  ...picture("08-register-filter", "Showing only EXPORT shipments"),
  ...legend([
    [1, "Here the **Type** filter is set to **EXPORT**. The box turns orange when a filter is on."],
    [2, "**Clear filter** removes all filters at once."],
    [3, "The count shows how many rows match."]
  ]),
  note("Tip:", "choose **(Blank)** in a drop-down to find rows where that column is empty, for example cheques with no refund status yet."),
  h2("8.2 Choosing columns"),
  ...picture("09-columns", "The Columns list"),
  ...legend([
    [1, "**Standard** shows the everyday columns, including cheque number, amount, cheque date, refund and payment. **All** shows every column."],
    [2, "Tick or untick any column. The website remembers your choice on your computer."]
  ]),
  h2("8.3 Seeing a whole row"),
  p("Click any row in the Register. A panel opens with every detail of that row, grouped into **Declaration**, **Voyage** and **Cheque and payment**."),
  ...picture("10-row-panel", "All the details of one row", 250),
  ...legend([
    [1, "The **arrows** move to the previous or next row without closing the panel. You can also use the **up and down arrow keys**."],
    [2, "Every container number is shown on its own."],
    [3, "**Track BL** opens the tracking page for this shipment."],
    [4, "**Edit row** opens the form to correct any detail."]
  ]),
  h2("8.4 Adding an entry by hand"),
  p("Click **Add entry** (Picture 12, number 1). Fill in what you know and click **Save**. You need at least an **Exit No or a BL number**."),
  ...picture("11-add-entry", "The Add entry form", 480),
  ...legend([
    [1, "Type the details. Dates use the calendar picker."],
    [2, "Choose the **Agent** from the list, so names are always spelled the same."],
    [3, "Click **Save**."]
  ]),
  note("Duplicate warning:", "if the Exit No or cheque number is already in the register, the website warns you before saving. Check the existing row first."),
  h2("8.5 Filling details from the shipping line (Sync BL)"),
  ...picture("12-sync-bl", "Sync BL"),
  ...legend([
    [1, "Type the **BL number**."],
    [2, "Choose the **shipping line**, or Auto-detect."],
    [3, "Click **Sync**. The website writes the shipping line, containers, ports, ETD and ETA to every row with that BL, or adds a new row."]
  ]),

  // 9
  h1("9. Scanning documents"),
  p("Instead of typing a customs declaration by hand, scan it. The website reads the Exit No, date, type, consignee, containers, ports, cheque number, cheque amount and **cheque date** for you. You check the values, then save."),
  h2("9.1 Scan a document"),
  ...picture("13-scan", "The Scan document page"),
  ...legend([
    [1, "**Scan** to scan a new document. **Documents** to see the ones already scanned (9.3)."],
    [2, "**Drag a PDF or photo** of the declaration (and deposit receipt) into this box..."],
    [3, "...or click **Choose file**. PDF, PNG, JPG, TIFF, BMP or WEBP, up to 20 MB."]
  ]),
  p("While the website reads the document you will see this animation. It usually takes under a minute. **The first scan of the day can take one to two minutes** while the scanner starts up."),
  ...picture("14-scanning", "Reading the document"),
  h2("9.2 Check the values and save"),
  p("When the scan is finished, the website shows what it read next to what the register already has."),
  ...picture("15-review", "Checking the scanned values"),
  ...legend([
    [1, "Which **register row** this document belongs to. The website finds it by the Exit No, or by the container numbers. If it is a new shipment, it says a new row will be added."],
    [2, "**From document:** what the website read. You can correct any value by typing in the box."],
    [3, "**Save:** ticked values will be saved. Empty register cells are ticked for you. \"Same\" means the register already has that value. Tick a box only if you want to **replace** what is in the register."],
    [4, "Click **Save to register**."]
  ]),
  note("Always check:", "a value with an **orange note** under it was hard to read (for example under a stamp). Compare it with the paper document before saving."),
  note("Voyage from another row:", "one booking's containers often travel on several exits. If another row has the same containers and a BL, the website offers to **take its BL, line, ETD and ETA**, so this exit also gets arrival reminders. Untick it if it is not the same voyage."),
  p("When it is saved you see a green message:"),
  ...picture("17-saved", "Saved to the register"),
  h2("9.3 Finding scanned documents"),
  p("Every document you scan is kept safely. Open **Scan document → Documents** (or **Scanned documents** in the menu)."),
  ...picture("18-documents", "Scanned documents, filed like folders"),
  ...legend([
    [1, "**Folders by month.** \"Not saved to the register\" holds documents that were scanned but never saved."],
    [2, "**Search** by file name, Exit No or the person who scanned it."],
    [3, "Each **document**: its name, Exit No, who scanned it and when, pages and size."],
    [4, "**Row 522** opens the register row it was saved to."],
    [5, "**Open** the document in a new tab, or **Download** it."]
  ]),
  note("Good to know:", "scanning the same file twice does not make a second copy."),

  // 10
  h1("10. Admin (admins only)"),
  p("Only admins see the **Admin** page. It has four tabs."),
  ...picture("23-admin-users", "Admin: Users"),
  ...legend([
    [1, "The four tabs: **Users**, **Agent Master**, **Activity log**, **Deleted rows**."],
    [2, "**Add user:** username, name, a temporary password and the role (**User** or **Admin**). The new person must choose their own password when they first sign in."],
    [3, "The list of users. Here you can reset a password, change a role or switch an account off."]
  ]),
  ...table(["Tab", "What it is for"], [
    ["**Agent Master**", "The official list of agent names. When two spellings mean the same agent, **merge** them so every row uses one name."],
    ["**Activity log**", "Who changed what, and when: every save, scan, sync and delete."],
    ["**Deleted rows**", "Rows that were deleted. Click **Restore** to bring one back."]
  ], [2400, CONTENT - 2400]),
  ...picture("25-admin-activity", "Admin: Activity log"),
  note("Users vs admins:", "users can add and edit entries, update statuses, sync BLs and scan documents. Only admins can delete rows, manage users and agents, and read the activity log."),

  // 11
  h1("11. Quick answers"),
  ...table(["Question", "Answer"], [
    ["The scan is taking a long time.", "The first scan after a quiet period takes one to two minutes while the scanner starts. Wait for it; do not upload again."],
    ["A scanned value is wrong.", "Correct it in the **From document** box before you click Save to register. You can also fix it later with **Edit row**."],
    ["I scanned a document but it is not in Documents.", "Look in the **Not saved to the register** folder, or search by file name. If it is still missing, scan it again."],
    ["A reminder will not go away.", "Tick **Payment received** (arrivals) or **Refund received** (cheques) on that shipment. Dismiss only hides it for you."],
    ["I clicked \"received\" by mistake.", "Open **Notification history** and click **Undo** on that reminder."],
    ["I deleted a row by mistake.", "Ask an admin to restore it from **Admin → Deleted rows**."],
    ["The ETA has passed but the ship shows as not arrived.", "This is correct: a ship only shows as Arrived when the shipping line confirms it. Use **Track** to get the latest news."],
    ["Track says the BL was not found.", "Check the BL number, then try **Auto-detect** for the shipping line."],
    ["I see someone else's change.", "The website updates by itself every few seconds, so everyone always sees the same data."]
  ], [3400, CONTENT - 3400]),
  h2("Where do I go to...?"),
  ...table(["I want to...", "Go to"], [
    ["See what is arriving soon", "Dashboard → **Arriving in 15 days**"],
    ["See which cheques to collect", "The **bell → Cheque refunds**, or Dashboard → **Refunds due**"],
    ["Mark a payment or refund as received", "Click the shipment → tick the box → **Save changes**"],
    ["Find the latest ETA of a ship", "**Track shipment** → type the BL → **Track**"],
    ["Add a new declaration", "**Scan document** (fastest), or Register → **Add entry**"],
    ["Find an old document", "**Scan document → Documents**"],
    ["Find all rows for one agent", "**Shipping agents**, or the Agent filter in the Register"],
    ["Download everything to Excel", "Dashboard or Register → **.xlsx**"]
  ], [4000, CONTENT - 4000])
];

/* ------------------------------------------------------------------ */
/* Document                                                            */
/* ------------------------------------------------------------------ */

const numberedLevels = { level: 0, format: LevelFormat.DECIMAL, text: "%1.", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 440, hanging: 340 } }, run: { bold: true, color: ORANGE } } };
const doc = new Document({
  creator: "Kenzol",
  title: "Kenzol Shipping Tracking: how to use the website",
  description: "Step-by-step guide for the Kenzol team",
  features: { updateFields: true },
  styles: {
    default: { document: { run: { font: FONT, size: 22, color: INK } } },
    paragraphStyles: [
      { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true, run: { font: FONT, size: 36, bold: true, color: INK }, paragraph: { spacing: { before: 0, after: 200 }, keepNext: true, outlineLevel: 0, border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: ORANGE, space: 6 } } } },
      { id: "Heading2", name: "Heading 2", basedOn: "Normal", next: "Normal", quickFormat: true, run: { font: FONT, size: 27, bold: true, color: ORANGE }, paragraph: { spacing: { before: 320, after: 120 }, keepNext: true, outlineLevel: 1 } }
    ]
  },
  numbering: {
    config: [
      { reference: "bullets", levels: [{ level: 0, format: LevelFormat.BULLET, text: "•", alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 440, hanging: 280 } }, run: { color: ORANGE } } }] },
      ...Array.from({ length: 20 }, (_, i) => ({ reference: `steps-${i + 1}`, levels: [numberedLevels] }))
    ]
  },
  sections: [{
    properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1440, bottom: 1440, left: 1440, right: 1440 } }, titlePage: true },
    headers: { default: new Header({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [run("Kenzol Shipping Tracking: user guide", { size: 16, color: MUTED })] })] }) },
    footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [run("Page ", { size: 16, color: MUTED }), new TextRun({ children: [PageNumber.CURRENT], font: FONT, size: 16, color: MUTED })] })] }) },
    children: [...cover, ...body]
  }]
});

Packer.toBuffer(doc).then((buffer) => { fs.writeFileSync(OUT, buffer); console.log("written", OUT, buffer.length); });
