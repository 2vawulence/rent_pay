/* ============================================================
   RENT PAY — CONFIGURATION DE CONNEXION & SÉCURITÉ
   Fichier : auth-config.js
   ============================================================
   C'EST ICI QUE VOUS POUVEZ MODIFIER :
   1. Le nom d'utilisateur (`username`)
   2. Le mot de passe (`passwordHash` ou `passwordPlain`)
   3. La durée de la session (`sessionDurationMinutes`, par défaut 10 min)

   NOTE DE SÉCURITÉ :
   - Par défaut, le mot de passe "boss1" est stocké sous forme d'empreinte
     chiffrée SHA-256 salée (`passwordHash`) pour ne pas apparaître en clair.
   - Option A (Recommandée - sécurisée) :
       Pour changer le mot de passe tout en gardant le chiffrement :
       1. Ouvrez la console du navigateur (F12) sur la page RentPay et tapez :
          await RentPayAuth.generateHash("votre_nouveau_mot_de_passe")
       2. Copiez le hash affiché et remplacez la valeur de `passwordHash` ci-dessous.
       3. Laissez `passwordPlain: ''` vide.
   - Option B (Rapide - locale) :
       Écrivez votre nouveau mot de passe entre guillemets dans `passwordPlain`
       (ex: passwordPlain: 'monNouveauMdp'). Il sera utilisé à la place de `passwordHash`.
       (Déconseillé si vous hébergez le site publiquement en ligne.)
   ============================================================ */

window.RENTPAY_AUTH_CONFIG = {
  // 1. NOM D'UTILISATEUR
  username: 'boss',

  // 2. MOT DE PASSE CHIFFRÉ (SHA-256 salé de "boss1" par défaut)
  passwordSalt: 'rentpay_ahyi_2026_v1',
  passwordHash: '911dd264402384f8b9dc75c3e1c8e237d8b1bfeacc4428e6ed8e526711af4b42',

  // Option rapide : laissez vide '' pour utiliser `passwordHash` (recommandé),
  // ou indiquez un mot de passe en clair ici pour le remplacer rapidement en local :
  passwordPlain: '',

  // 3. DURÉE DE SESSION (en minutes) — se ferme automatiquement après 10 minutes
  sessionDurationMinutes: 10,

  // 4. PROTECTION ANTI-FORCE BRUTE (blocage temporaire après X échecs)
  maxAttempts: 5,
  lockoutSeconds: 60
};
