# Agni Forge shell integration (PowerShell), passed with -EncodedCommand after the user's profile.
if ($env:KSF_NONCE) {
  $global:_ksf_nonce = $env:KSF_NONCE
}
Remove-Item Env:KSF_NONCE -ErrorAction SilentlyContinue
if (-not $global:__ksfIntegrated) {
  $global:__ksfIntegrated = $true
  $global:__ksfOriginalPrompt = $function:prompt
  $global:__ksfFirst = $true
  function global:prompt {
    $ok = $?
    $code = $global:LASTEXITCODE
    $e = [char]27
    $b = [char]7
    $n = $global:_ksf_nonce
    $out = ''
    if (-not $global:__ksfFirst) {
      $c = if ($ok) { 0 } elseif ($code) { $code } else { 1 }
      $out += "$e]133;D;$c;ksf=$n$b"
    }
    $global:__ksfFirst = $false
    $loc = $executionContext.SessionState.Path.CurrentLocation
    if ($loc.Provider.Name -eq 'FileSystem') {
      $p = $loc.ProviderPath -replace '\\', '/'
      $out += "$e]7;file://$env:COMPUTERNAME/$p$b"
    }
    $out += "$e]133;A;ksf=$n$b"
    $rest = & $global:__ksfOriginalPrompt
    $global:LASTEXITCODE = $code
    $out + $rest + "$e]133;B;ksf=$n$b"
  }
  # Command text (OSC 633;E) and command-start mark (OSC 133;C) when Enter runs a line.
  # Only when Enter is still PSReadLine's own AcceptLine, so a user's binding is kept.
  if (Get-Module -Name PSReadLine) {
    try {
      $h = Get-PSReadLineKeyHandler -Bound -ErrorAction SilentlyContinue | Where-Object { $_.Key -eq 'Enter' } | Select-Object -First 1
      if ($h -and $h.Function -eq 'AcceptLine') {
        Set-PSReadLineKeyHandler -Chord Enter -ScriptBlock {
          $line = $null
          $cursor = $null
          [Microsoft.PowerShell.PSConsoleReadLine]::GetBufferState([ref]$line, [ref]$cursor)
          # A line that ends exactly at the right edge leaves the Windows console one row further down than the line
          # breaks it sends say, and later redraws land on the wrong row (FG-034). The console sends a full
          # position only for a move that is more than one row down, and drops what no mark follows: so up to the line,
          # the mark, and back down.
          $up = ''
          $back = ''
          $edge = $false
          if ($line -and $env:OS -eq 'Windows_NT') {
            [Microsoft.PowerShell.PSConsoleReadLine]::SetCursorPosition($line.Length)
            $edge = [Console]::CursorLeft -eq 0
          }
          [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine()
          $row = [Console]::CursorTop - [Console]::WindowTop + 1
          if ($edge -and $row -gt 2) {
            $up = "$([char]27)[$($row - 2);3H"
            $back = "$([char]27)[$row;1H"
          }
          $n = $global:_ksf_nonce
          if ($line) {
            $safe = ($line -replace '[\x00-\x1f]', ' ')
            [Console]::Write("$up$([char]27)]633;E;ksf=$n;$safe$([char]7)$back")
          }
          [Console]::Write("$([char]27)]133;C;ksf=$n$([char]7)")
        }
      }
    } catch {}
  }
}
