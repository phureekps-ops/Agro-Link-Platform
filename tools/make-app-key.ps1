# Create the upload key for Google Play. Run through tools\make-app-key.bat. The key stays on this computer.
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:USERPROFILE 'AgroLink-App-Key'
$pfx = Join-Path $dir 'agrolink-upload.p12'
if (Test-Path $pfx) { Write-Host "Key already exists: $pfx"; Write-Host 'Keep using it. Do not make a new one.' }
else {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $a = Read-Host 'New password for the key (at least 8 characters)' -AsSecureString
  $b = Read-Host 'Type it again' -AsSecureString
  $pa = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($a))
  $pb = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($b))
  if ($pa -cne $pb) { throw 'The two passwords are not the same.' }
  if ($pa.Length -lt 8) { throw 'The password is too short.' }
  $cert = New-SelfSignedCertificate -Subject 'CN=AgroLink, C=TH' -KeyAlgorithm RSA -KeyLength 4096 -KeyExportPolicy Exportable -KeyUsage DigitalSignature -NotAfter (Get-Date).AddYears(30) -CertStoreLocation 'Cert:\CurrentUser\My'
  Export-PfxCertificate -Cert $cert -FilePath $pfx -Password $a | Out-Null
  Remove-Item -Path ("Cert:\CurrentUser\My\" + $cert.Thumbprint)
  Write-Host "Key saved: $pfx"
}
[Convert]::ToBase64String([IO.File]::ReadAllBytes($pfx)) | Set-Clipboard
Write-Host ''
Write-Host 'The key text is on the clipboard now.'
Write-Host '1. GitHub > Settings > Secrets and variables > Actions > New repository secret'
Write-Host '   Name: ANDROID_KEYSTORE_BASE64     Secret: paste (Ctrl+V)'
Write-Host '2. Add one more secret'
Write-Host '   Name: ANDROID_KEYSTORE_PASSWORD   Secret: the password you typed'
Write-Host '3. Copy the folder AgroLink-App-Key to a USB drive and keep the password safe.'
Read-Host 'Press Enter to clear the clipboard and finish' | Out-Null
Set-Clipboard -Value ' '
Write-Host '===== DONE - no errors ====='
