# PDF Atelier — éditeur PDF en ligne

**Essayer : https://pdf-atelier.netlify.app**

> **Vos fichiers restent sur votre ordinateur : tout se passe dans votre navigateur, rien n'est envoyé sur internet.**

PDF Atelier est un éditeur de PDF qui fonctionne entièrement dans le navigateur. Les PDF sont ouverts,
modifiés et enregistrés sur l'ordinateur du visiteur. Le site n'est qu'un hébergement de fichiers et ne
reçoit aucun document. Une règle de sécurité du navigateur (Content-Security-Policy) interdit en plus à
la page d'envoyer des données ailleurs.

C'est la version web de mon application de bureau *PDF Atelier* (Windows, Python / PySide6 / PyMuPDF).

![Signer et dater un contrat](captures/2-signer-et-dater.png)

## Fonctionnalités

- Ouvrir et **fusionner** plusieurs PDF (et des images, ajoutées comme pages)
- Voir les pages, les **réorganiser en glissant** les miniatures, en supprimer, les tourner
- Insérer une page blanche ou une image, **extraire** des pages choisies
- **Ajouter du texte** : polices, taille, couleur, gras, italique, plusieurs lignes, alignement
- Ajouter **la date** dans le format choisi (« Fait à Lyon, le 4 décembre 2026 »…)
- **Signer** : import d'une photo ou d'un scan de sa signature, fond retiré automatiquement,
  signature gardée dans le navigateur pour la fois suivante
- **Effacer vraiment** du texte déjà présent dans le PDF (il est retiré du fichier, pas juste caché),
  ou le remplacer
- **Gomme** : effacer tout ce qui se trouve dans un rectangle
- Annuler / rétablir, zoom, thème clair ou sombre
- **Enregistrer** télécharge une copie « nom - modifié.pdf » : le fichier d'origine n'est jamais modifié
- Fonctionne aussi en glisser-déposer depuis l'explorateur de fichiers

## Technique

- HTML, CSS et JavaScript (modules ES), sans framework ni étape de compilation
- [MuPDF.js](https://mupdf.readthedocs.io/) (WebAssembly) pour lire, afficher, modifier et écrire les PDF,
  y compris l'effacement réel du texte (*redaction*)
- Le texte ajouté est mis en page avec les mesures exactes des polices standard du PDF, et l'aperçu à
  l'écran est rendu par MuPDF lui-même : ce qu'on voit est ce qui est enregistré
- Détourage de la signature : estimation locale du papier (filtre maximum puis flou), seuil progressif
  réglable et filtre médian, le tout en JavaScript sur les pixels de l'image
- Tests du moteur avec `node --test` (`npm test`) ; captures d'écran produites par `tests/captures.mjs` (Edge sans fenêtre piloté par le protocole DevTools)

## Lancer en local

```bash
npm install          # installe MuPDF.js
npm test             # tests du moteur
python -m http.server 8000 --directory site
```

puis ouvrir http://localhost:8000.

## Comment ce projet a été réalisé

Projet réalisé avec l'IA (Claude). J'ai rédigé le cahier des charges et fait les choix fonctionnels :
effacement réel du texte, signature mémorisée, format de date au choix, copie sans toucher l'original,
fichiers qui restent sur l'ordinateur. J'ai aussi validé les tests et le résultat.

## Licence

Code sous licence **GNU AGPL v3 ou ultérieure** (voir `LICENSE`), comme MuPDF.js qu'il utilise.
MuPDF est un logiciel d'Artifex Software, Inc.
