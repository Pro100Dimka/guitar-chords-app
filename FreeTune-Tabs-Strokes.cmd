@echo off
setlocal DisableDelayedExpansion
set "FREETUNE_STROKE_DECISIONS=1"
"%~dp0FreeTune-Tabs.cmd" %*
