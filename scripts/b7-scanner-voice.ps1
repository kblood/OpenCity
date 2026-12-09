# Bake the original scanner vocabulary using the installed English Desktop voice.
# Run from any directory. The game slices the bank and decodes each clip once.
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$words = [ordered]@{
    suspect = 'Suspect vehicle'; heading = 'heading';
    black = 'black'; white = 'white'; gray = 'gray'; red = 'red';
    tan = 'tan'; orange = 'orange'; yellow = 'yellow'; green = 'green';
    teal = 'teal'; blue = 'blue'; purple = 'purple';
    aster_sedan = 'Aster Sedan'; vireo_coupe = 'Vireo Coupay'; mote_hatch = 'Mote Hatch';
    halden_suv = 'Halden S U V'; tolvan_box = 'Tolvan box truck';
    north = 'north'; east = 'east'; south = 'south'; west = 'west';
    lost = 'Vehicle description no longer matches. Search the last sighting.';
    spikes = 'Traffic units, strip is down.';
    heavy = 'Heavy unit responding.';
    airborne = 'Air support on station.';
}
$voice = New-Object -ComObject SAPI.SpVoice
$voice.Voice = $voice.GetVoices().Item(0)
if ($voice.Voice.GetDescription() -notlike '*English*') { throw 'An English SAPI voice is required.' }
$voice.Rate = 2
$bank = [System.IO.MemoryStream]::new()
$index = [ordered]@{}
$temporary = Join-Path ([System.IO.Path]::GetTempPath()) ('opencity-scanner-' + [guid]::NewGuid() + '.wav')
try {
    foreach ($word in $words.Keys) {
        $stream = New-Object -ComObject SAPI.SpFileStream
        $stream.Format.Type = 18 # 16 kHz, 16-bit mono
        $stream.Open($temporary, 3, $false)
        $voice.AudioOutputStream = $stream
        [void]$voice.Speak($words[$word])
        $stream.Close()
        $wav = [System.IO.File]::ReadAllBytes($temporary)
        for ($offset = 12; $offset + 8 -lt $wav.Length; $offset += 8 + $size + ($size % 2)) {
            $size = [BitConverter]::ToInt32($wav, $offset + 4)
            if ([Text.Encoding]::ASCII.GetString($wav, $offset, 4) -eq 'data') { break }
        }
        $start = $offset + 8
        $end = $start + $size
        while ($start -lt $end -and [Math]::Abs([int][BitConverter]::ToInt16($wav, $start)) -lt 180) { $start += 2 }
        while ($end -gt $start -and [Math]::Abs([int][BitConverter]::ToInt16($wav, $end - 2)) -lt 180) { $end -= 2 }
        $start = [Math]::Max($offset + 8, $start - 320)
        $end = [Math]::Min($offset + 8 + $size, $end + 320)
        $index[$word] = @($bank.Position, ($end - $start))
        $low = 0.0
        $smooth = 0.0
        for ($i = $start; $i -lt $end; $i += 2) {
            $sample = [BitConverter]::ToInt16($wav, $i)
            $low += .12 * ($sample - $low)
            $smooth += .65 * ($sample - $low - $smooth)
            $radio = [int16](23000 * [Math]::Tanh($smooth / 13500))
            $bytes = [BitConverter]::GetBytes($radio)
            $bank.Write($bytes, 0, $bytes.Length)
        }
    }
    [System.IO.File]::WriteAllBytes((Join-Path $repo 'public/audio/scanner.pcm'), $bank.ToArray())
    $index | ConvertTo-Json -Compress | Set-Content (Join-Path $repo 'src/game/sound/scanner-samples.json') -Encoding utf8
} finally {
    $bank.Dispose()
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
}
