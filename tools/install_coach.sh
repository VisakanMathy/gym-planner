#!/bin/zsh
# Install (or reinstall) the coach as an always-on launchd job.
#   tools/install_coach.sh            install / restart
#   tools/install_coach.sh remove     uninstall
set -e
LABEL=com.gymplanner.coach
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
REPO=${0:A:h:h}
[[ $1 == remove ]] || (cd $REPO/db && $REPO/.venv/bin/python -c 'import sb; sb.only_in_production("the always-on job")')      # before the running one is touched
launchctl bootout gui/$(id -u)/$LABEL 2>/dev/null || true
if [[ $1 == remove ]]; then rm -f $PLIST; echo "removed"; exit 0; fi
cat > $PLIST <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$REPO/.venv/bin/python</string><string>$REPO/bot/bot.py</string><string>run</string></array>
  <key>WorkingDirectory</key><string>$REPO</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>30</integer>
  <key>StandardOutPath</key><string>$HOME/Library/Logs/gym-coach.log</string>
  <key>StandardErrorPath</key><string>$HOME/Library/Logs/gym-coach.log</string>
</dict></plist>
PL
launchctl bootstrap gui/$(id -u) $PLIST
echo "installed: coach bot running (log: ~/Library/Logs/gym-coach.log)"
