# Download Keycat

Keycat is currently distributed as a Windows portable build produced by GitHub Actions.

## Latest build

1. Open the Windows build workflow:
   https://github.com/jinzicheng/keycat-pet/actions/workflows/build-windows.yml
2. Select the latest successful run.
3. Download the `Keycat-win32-x64` artifact.
4. Unzip it and run `Keycat.exe`.

## Code signing

Keycat currently has no trusted code-signing certificate. The SignPath Foundation application was not approved on 2026-12-01 because the project did not yet meet the Foundation's public-visibility requirements. Until a commercial certificate or paid signing service is available, the downloadable build is unsigned and Windows SmartScreen may show an unknown publisher warning.

## Build from source

```powershell
npm ci
npm run pack:win:portable
```

The build script compiles `hookserver.cs` with the .NET Framework C# compiler and packages the Electron app. No prebuilt binary from a third party is required.

