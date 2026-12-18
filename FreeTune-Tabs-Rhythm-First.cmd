@echo off
setlocal DisableDelayedExpansion
set "FREETUNE_RHYTHM_FIRST=1"
"%~dp0FreeTune-Tabs-Arrangement.cmd" --single-guitar-bus %*
