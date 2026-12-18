@echo off
setlocal DisableDelayedExpansion
set "FREETUNE_PULSE_RECOVERY=1"
"%~dp0FreeTune-Tabs-Complete.cmd" %*
