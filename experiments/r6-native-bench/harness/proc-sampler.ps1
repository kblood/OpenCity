# R6 process-tree sampler. Reads a comma-separated list of root pids per stdin line and answers one JSON line: every
# descendant (parent-pid walk, guarded against pid reuse by creation time) with CPU time, working set, private bytes
# and affinity. Kept alive for the whole harness run so each snapshot costs one CIM query, not a PowerShell start.
$ErrorActionPreference = 'SilentlyContinue'
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $roots = @($line.Trim().Split(',') | Where-Object { $_ } | ForEach-Object { [int]$_ })
  $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, KernelModeTime, UserModeTime, WorkingSetSize, PrivatePageCount, CreationDate, CommandLine
  $t = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $children = @{}
  $byId = @{}
  foreach ($p in $all) {
    $byId[[int]$p.ProcessId] = $p
    $k = [int]$p.ParentProcessId
    if (-not $children.ContainsKey($k)) { $children[$k] = New-Object System.Collections.ArrayList }
    [void]$children[$k].Add($p)
  }
  $out = New-Object System.Collections.ArrayList
  $seen = @{}
  $stack = New-Object System.Collections.Stack
  foreach ($r in $roots) { if ($byId.ContainsKey($r)) { $stack.Push($byId[$r]) } }
  while ($stack.Count -gt 0) {
    $p = $stack.Pop()
    $id = [int]$p.ProcessId
    if ($seen.ContainsKey($id)) { continue }
    $seen[$id] = $true
    $aff = $null
    try { $aff = [int64](Get-Process -Id $id -ErrorAction Stop).ProcessorAffinity } catch { }
    $type = 'main'
    if ($p.CommandLine -match '--type=([\w-]+)') { $type = $Matches[1] }
    if ($type -eq 'utility' -and $p.CommandLine -match '--utility-sub-type=([\w.]+)') { $type = 'utility:' + $Matches[1] }
    [void]$out.Add([ordered]@{ pid = $id; ppid = [int]$p.ParentProcessId; name = $p.Name; type = $type;
      cpu100ns = [int64]$p.KernelModeTime + [int64]$p.UserModeTime; ws = [int64]$p.WorkingSetSize; priv = [int64]$p.PrivatePageCount; affinity = $aff })
    if ($children.ContainsKey($id)) { foreach ($c in $children[$id]) { if ($c.CreationDate -ge $p.CreationDate) { $stack.Push($c) } } }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 4 ([ordered]@{ t = $t; procs = @($out) })))
  [Console]::Out.Flush()
}
