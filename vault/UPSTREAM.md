# Vault source

The backend and frontend are sourced from
[SurStor/SurStor_Vault at 7225868](https://github.com/SurStor/SurStor_Vault/tree/722586851f139ea4011597de925a4f63707b86c7).
Original backend tree `a813c6c0260f44c8d4fa19e6e77626fe31f5b858` and
frontend tree `095ee531a431fffc257ea66ed3bb97da8a4299ec`.
See the [included license](backend/LICENSE) and upstream documentation.

This distribution omits the tokenizer resource excluded by the model-free
Vault profile. The dashboard supplies an alternative workspace, branding and
registration link in Accounts.tsx. The encrypted API client identifies a
gateway write limit as a rejected request so an importer can pause before
retrying. The backend account storage and cryptography remain unchanged.

The usage event validator in usage-bridge is sourced from the website's
existing published usage wheel, version 0.2.0. The reporter uses a separate
Python namespace to avoid importing a legacy installation.
