# Modified omp-cef 1.4.1 client source

The files in src/ are the complete replacement source files for the 15 differences from upstream v1.4.1. All other project files are unchanged.
Upstream: https://github.com/aurora-mp/omp-cef/tree/v1.4.1 (MIT license).
The client is distributed with the corresponding source changes and license notices. Users may modify and rebuild the client for their own use, including relinking against a modified OpenAL Soft library.

## Build and relink

Clone the v1.4.1 tag with submodules, copy this directory's src/ files over the upstream src/ tree, and use the Visual Studio 2022 x86 toolchain and CMake 3.31.8. Initialize the dependency submodules. The build used the following dependency revisions:

- kcp: f4f3a89cc632647dabdcb146932d2afd5591e62e
- tiny-aes: 23856752fbd139da0b8ca6e471a13d5bcc99a08d
- samp-api: 6d4db99ab41f19d1a6a7c6cd48f5878bd1e14b62
- asio: 231cb29bab30f82712fcd54faaea42424cc6e710
- samp-cmake: c0a898698b0003b83c2b2aeaa8a2950d573cc79b

Use the vcpkg manifest from the upstream tag (baseline 8f28427e139dc155faa17ce0055dd612019866ba). OpenAL Soft 1.24.3 source: https://github.com/kcat/openal-soft/tree/1.24.3 ; port and build patches: https://github.com/microsoft/vcpkg/tree/8f28427e139dc155faa17ce0055dd612019866ba/ports/openal-soft . OpenAL Soft is LGPL-licensed; its notices are bundled in lib/cef-licenses. To relink with a modified library, rebuild the OpenAL Soft port with the modified source using the same x86-windows-static triplet, and rebuild the Client target.

Configure and build from the upstream checkout (PowerShell; set VCPKG_ROOT to the vcpkg checkout):

```powershell
cmake -S . -B build -G "Visual Studio 17 2022" -A Win32 "-DCMAKE_TOOLCHAIN_FILE=$env:VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake" -DVCPKG_MANIFEST_FEATURES=client -DVCPKG_TARGET_TRIPLET=x86-windows-static -DBUILD_CLIENT=ON -DBUILD_SERVER_SAMP=OFF -DBUILD_SERVER_OMP=OFF -DCEF_GAME_DIR= -DCEF_CLIENT_DEPLOY_DIR=
cmake --build build --config Release --target Client
```

CEF SDK: 158.0.3+g8c29be2+chromium-158.0.8127.18, windows32. Use the pinned SDK downloaded by upstream CMake. The released DLL SHA-256 is ff8b9ac51d4e6fa1e3ce704338f387835465927208dd90747306da6c6be55d41; different local builds need not be byte-identical.

These build instructions are not a restriction on exercise of any third-party license. The official launcher checks the exact distributed DLL hash for integrity; a user rebuilding the client can run their own modified build outside the official launcher.
