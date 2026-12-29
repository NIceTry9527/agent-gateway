// Credential store. API keys never live in config files: config holds only a
// reference name. Windows: built-in Credential Manager (CredWrite/CredRead
// via PowerShell P/Invoke, local machine only, no cloud). Non-Windows /
// tests: in-memory mock with explicit degraded flag.
import { spawnSync } from 'node:child_process';

const memory = new Map();
export const credentialBackend = process.platform === 'win32' ? 'windows-credential-manager' : 'memory-mock-degraded';

const PS_TYPE = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class AgCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob;
    public uint Persist; public uint AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredWrite(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr cred);
}
"@ -ErrorAction Stop
`;

function ps(script, env = {}) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', PS_TYPE + script],
    { encoding: 'utf8', env: { ...process.env, ...env } });
  return (r.stdout || '').trim();
}

export function setCredential(ref, value) {
  if (process.platform === 'win32') {
    const out = ps(`
      $blob = [System.Text.Encoding]::Unicode.GetBytes($env:AG_SECRET)
      $ptr = [System.Runtime.InteropServices.Marshal]::AllocHGlobal($blob.Length)
      [System.Runtime.InteropServices.Marshal]::Copy($blob, 0, $ptr, $blob.Length)
      $cred = New-Object AgCred+CREDENTIAL
      $cred.Type = 1; $cred.TargetName = 'agent-gateway:${ref}'; $cred.UserName = 'agent-gateway'
      $cred.CredentialBlobSize = $blob.Length; $cred.CredentialBlob = $ptr; $cred.Persist = 2
      if ([AgCred]::CredWrite([ref]$cred, 0)) { 'ok' } else { 'fail' }
      [System.Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
    `, { AG_SECRET: value });
    if (out.includes('ok')) { memory.set(ref, value); return { stored: true, backend: credentialBackend }; }
    memory.set(ref, value);
    return { stored: true, backend: 'memory-mock-degraded', note: 'Credential Manager write failed; kept in memory only, not on disk' };
  }
  memory.set(ref, value);
  return { stored: true, backend: credentialBackend, note: 'non-Windows: in-memory only, not persisted' };
}

export function getCredential(ref) {
  if (memory.has(ref)) return memory.get(ref);
  if (process.platform === 'win32') {
    const out = ps(`
      $ptr = [IntPtr]::Zero
      if ([AgCred]::CredRead('agent-gateway:${ref}', 1, 0, [ref]$ptr)) {
        $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][AgCred+CREDENTIAL])
        $bytes = New-Object byte[] $cred.CredentialBlobSize
        [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
        [System.Text.Encoding]::Unicode.GetString($bytes)
        [AgCred]::CredFree($ptr)
      }
    `);
    if (out) { memory.set(ref, out); return out; }
    return null;
  }
  return null;
}

export function deleteCredential(ref) {
  const had = memory.delete(ref);
  if (process.platform === 'win32') {
    ps(`[AgCred]::CredDelete('agent-gateway:${ref}', 1, 0) | Out-Null`);
  }
  return had;
}

export function listCredentialRefs() { return [...memory.keys()]; }
export function purgeCredentials() { const n = memory.size; memory.clear(); return n; }
