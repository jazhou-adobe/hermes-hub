---
status: accepted
---

# Revision contents live in a content-addressed folder beside hub.db, and backups hard-link it

Revision contents (bundles and screenshots) can reach 256 MiB per Revision, far beyond the 4 MiB inline Attachments `hub.db` holds today. Each daily `VACUUM INTO` backup copies the whole database, kept 7 times. So the Hub copies each submitted path into `<data folder>/contents/sha256/<ab>/<hash>`: immutable files, deduplicated per file across every Revision and Design Review. `hub.db` keeps only the manifests and the `/r/<token>/` mapping. A backup becomes a folder `backups/hub-YYYY-MM-DD/` holding `hub.db` plus `contents/` as hard links, so contents cost no extra disk, a pruned file survives until the last backup that refers to it ages out, and `restore` brings back the database and its files together.

Decided in [How do Revision contents reach the Hub and get stored, capped and pruned?](https://github.com/jazhou-adobe/hermes-hub/issues/51).

## Considered Options

- **Blobs inside `hub.db`.** Rejected because every backup would copy all contents again, serving would read each file into memory, and pruning would free no disk until a full `VACUUM`.
- **The same folder with backups left as `.db` files only.** Rejected because a restore could name files pruned since, and a lost `contents/` would have no copy in the Hub's backups.

## Consequences

- **Backups change format.** `hermes-hub backup` and `restore` handle a folder, not a single `.db` file. Backups to another volume copy the files instead of linking them.
- **Files can't be edited in place.** A file's name is its hash, so the Hub never modifies one. It injects the Storage shim into HTML at serve time ([ADR 0005](0005-design-theme-and-frame-injection.md)).
- **Pruning (`[retention] contents_days`, 14 days by default) deletes files only, never manifests or feedback.** It spares the latest Revision of every Design Review and any Revision with an Approve verdict.
