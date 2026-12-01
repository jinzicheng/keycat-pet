# Download Keycat

Keycat is currently distributed as a Windows portable build produced by GitHub Actions.

## Latest build

1. Open the Windows build workflow:
   https://github.com/jinzicheng/keycat-pet/actions/workflows/build-windows.yml
2. Select the latest successful run.
3. Download the `Keycat-win32-x64` artifact.
4. Unzip it and run `Keycat.exe`.

## Code signing

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

Keycat is applying for SignPath Foundation code signing. Until the application is approved, the downloadable build is unsigned and Windows SmartScreen may show an unknown publisher warning.

## Build from source

```powershell
npm ci
npm run pack:win:portable
```

The build script compiles `hookserver.cs` with the .NET Framework C# compiler and packages the Electron app. No prebuilt binary from a third party is required.
