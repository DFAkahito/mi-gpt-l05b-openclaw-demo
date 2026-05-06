param(
  [ValidateSet('same-turn', 'wake-question', 'question-only', 'enter-then-question', 'native-audio')]
  [string]$Mode = 'same-turn'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
Set-Location $repoRoot

$SameTurnText = [System.Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String('5bCP54ix5ZCM5a2m77yM5omT5byA5Yqp5omL77yM5LuK5aSp5aSp5rCU5oCO5LmI5qC3')
)
$QuestionText = [System.Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String('5LuK5aSp5aSp5rCU5oCO5LmI5qC3')
)
$EnterText = [System.Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String('5omT5byA5Yqp5omL')
)
$NativeAudioText = [System.Text.Encoding]::UTF8.GetString(
  [Convert]::FromBase64String('5om+6YKj5Liq5a6k5Y+L')
)

function Invoke-WakeUp {
  @'
import { readFile } from "node:fs/promises";
import { MiIOT } from "mi-service-lite";
const raw = await readFile(".mi.json", "utf8");
const cache = JSON.parse(raw);
const miiot = new MiIOT(cache.miiot);
const wake = await miiot.doAction(5, 1);
console.log(JSON.stringify({ wake, at: new Date().toLocaleTimeString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" }) }, null, 2));
'@ | node --input-type=module -
}

function Speak-Text([string]$Text) {
  Add-Type -AssemblyName System.Speech
  $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
  $synth.SelectVoice('Microsoft Huihui Desktop')
  $synth.Rate = -1
  $synth.Volume = 100
  Write-Output ('PLAY {0} {1}' -f (Get-Date -Format 'HH:mm:ss.fff'), $Text)
  $synth.Speak($Text)
}

Write-Output ('PROBE_START {0} mode={1}' -f (Get-Date -Format 'HH:mm:ss.fff'), $Mode)

switch ($Mode) {
  'same-turn' {
    Speak-Text $SameTurnText
    Start-Sleep -Seconds 15
  }
  'wake-question' {
    Invoke-WakeUp
    Start-Sleep -Seconds 2
    Speak-Text $QuestionText
    Start-Sleep -Seconds 15
  }
  'question-only' {
    Speak-Text $QuestionText
    Start-Sleep -Seconds 15
  }
  'enter-then-question' {
    Speak-Text $EnterText
    Start-Sleep -Seconds 4
    Speak-Text $QuestionText
    Start-Sleep -Seconds 15
  }
  'native-audio' {
    Invoke-WakeUp
    Start-Sleep -Seconds 2
    Speak-Text $NativeAudioText
    Start-Sleep -Seconds 15
  }
}

Write-Output ('PROBE_END {0}' -f (Get-Date -Format 'HH:mm:ss.fff'))
