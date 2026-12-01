Legacy Launcher bundles a modified omp-cef 1.4.1 x86 client.dll (SHA-256 ff8b9ac51d4e6fa1e3ce704338f387835465927208dd90747306da6c6be55d41).
Upstream source: https://github.com/aurora-mp/omp-cef/tree/v1.4.1
The modification hides native chat while a visible interactive CEF overlay controls chat input, and restores the previous display mode when the last overlay closes. The runtime is otherwise downloaded from the pinned upstream release. Third-party license notices are included in this directory.
Corresponding modified source and rebuild instructions: https://github.com/BladimirFC/legacy-launcher/tree/v0.1.13/third-party/omp-cef-1.4.1
