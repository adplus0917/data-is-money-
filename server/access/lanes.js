// ============================================================
// PREPARED 2026-11-29 (integration night) — replaces server/lanes.js
// in the dim-access module at deploy time.
//
// Folder patterns were re-mapped from the module's guesses
// (clients/, clients/*/buyer/, clients/*/marketing/) to the REAL
// bucket layout of dataismoney-crewuploads (us-east-2), listed live
// on 2026-11-29:
//   coastal-pointe-homes/field/      552 files, flat
//   coastal-pointe-homes/marketing/  1,080 files, flat
//   coastal-pointe-homes/photos/     346 files, flat
//   coastal-pointe-homes/videos/     0 files (stream configured, empty)
//   montana-equipment/field/         0 files (stream configured, empty)
//   miguel-speed-test/field/         1 file
// There are NO clients/, legal/ or per-client folders in this bucket:
// DATA-client material lives in the Vault / worker-folder systems
// (DB-driven), which this module does not touch.
//
// Panama lanes (Miguel, 2026-11-29): cold_caller + file_reviewer are
// seed DATA like every other lane — no code forks.
// ============================================================
const PANEL_TABS = ["submissions", "leads", "crm", "appointments", "feedback", "chats", "messages", "vault"];  // the panel's existing tabs
const ACCESS_TABS = ["folders", "mywork", "board", "activity", "team"];                                      // added by this module
const ALL_TABS = [...PANEL_TABS, ...ACCESS_TABS];

const ROLES = [
  { key: "ceo", label: "CEO", is_ceo: true, tabs: ALL_TABS, folders: [] },   // CEO passes every check; folderRules() gives the whole bucket
  { key: "admin_work", label: "Admin — Work", tabs: ["submissions", "leads", "crm", "appointments", "vault", "folders", "mywork"],
    folders: [["coastal-pointe-homes/", "edit"]] },                          // the whole Coastal Pointe upload tree (field/photos/videos/marketing)
  { key: "admin_sales", label: "Admin — Sales / Buying", tabs: ["submissions", "leads", "crm", "vault", "folders", "mywork"],
    folders: [] },                                                           // buyer-side folders live in the Vault system, not in this bucket — nothing to grant here
  { key: "admin_marketing", label: "Admin — Marketing", tabs: ["feedback", "chats", "messages", "folders", "mywork"],
    folders: [["coastal-pointe-homes/marketing/", "edit"], ["coastal-pointe-homes/photos/", "view"], ["coastal-pointe-homes/videos/", "view"]] },
  { key: "legal", label: "Legal", tabs: ["folders", "mywork"],
    folders: [["legal/", "edit"]] },                                         // legal/ does not exist in the bucket yet — create the placeholder prefix at deploy (runbook step D6)
  { key: "employee", label: "Employee", tabs: ["folders", "mywork"], folders: [] },   // template for growth: sees assigned work + team folders

  /* ---------------- Panama remote team (structure only — nobody hired yet) ---------------- */
  { key: "cold_caller", label: "Cold Caller — Panama", tabs: ["leads", "crm", "mywork"],
    folders: [] },                                                           // no folders, no vault, no submissions, no appointments; work arrives as lead assignments
  { key: "file_reviewer", label: "File Reviewer — Panama", tabs: ["folders", "mywork"],
    folders: [["coastal-pointe-homes/field/", "view"], ["coastal-pointe-homes/photos/", "view"], ["coastal-pointe-homes/videos/", "view"]] },
                                                                             // VIEW-only on the upload-intake streams; never edit.
                                                                             // NOTE (module rule): a folder ASSIGNMENT grants 'edit' while open,
                                                                             // for every lane — managers should assign Panama reviewers
                                                                             // 'task'/'submission' work, or accept the module rule knowingly.
];

module.exports = { PANEL_TABS, ACCESS_TABS, ALL_TABS, ROLES };
