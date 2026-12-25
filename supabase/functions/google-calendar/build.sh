#!/bin/sh
# The schedule rules, copied from the app so both always agree. Run after changing schedule.js (core.test.js checks it).
cd "$(dirname "$0")" && { echo '// Made by build.sh from /schedule.js. Change that one.'; cat ../../../schedule.js; echo 'export { PARTS, addDays, partOf, sameKind, usual, doneRows, openRows };'; } > schedule.js
