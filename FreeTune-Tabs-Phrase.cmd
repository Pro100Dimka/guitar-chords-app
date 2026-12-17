@echo off
setlocal DisableDelayedExpansion
set "FREETUNE_HELD_VOICING=1"
"%~dp0FreeTune-Tabs.cmd" %*
