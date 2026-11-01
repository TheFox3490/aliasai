param([Parameter(Mandatory=$true)][string]$OutputDirectory)
# Test input only. This is never loaded by the app and is not an answer TTS adapter.
Add-Type -AssemblyName System.Speech
$fixtureSpeaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $fixtureSpeaker.SelectVoice('Microsoft Irina Desktop')
  $fixtureFormat = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
  $fixturePhrases = @(
    'Привет. Меня зовут Анна. Мой любимый цвет зелёный. Запомни это, пожалуйста.',
    'Давай ненадолго отвлечёмся. Сколько будет два плюс три? Ответь коротко.',
    'Как меня зовут и какой мой любимый цвет? Ответь кратко.'
  )
  for ($fixtureIndex = 0; $fixtureIndex -lt $fixturePhrases.Count; $fixtureIndex++) {
    $fixtureSpeaker.SetOutputToWaveFile((Join-Path $OutputDirectory "speech-$fixtureIndex.wav"), $fixtureFormat)
    $fixtureSpeaker.Speak($fixturePhrases[$fixtureIndex])
    $fixtureSpeaker.SetOutputToNull()
  }
} finally { $fixtureSpeaker.Dispose() }
