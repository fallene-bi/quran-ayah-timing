import { bootstrapApplication } from '@angular/platform-browser';
import { RouteReuseStrategy, provideRouter, withHashLocation } from '@angular/router';
import { IonicRouteStrategy, provideIonicAngular } from '@ionic/angular';

import { AppComponent } from './app/app.component';
import { routes } from './app/app.routes';
import { installWebApi } from './app/services/web-api';

// Navigateur (`npm run web`) : pont vers le serveur local, comme celui d'Electron
installWebApi();

// Hash : l'application est chargée depuis un fichier local (file://) dans Electron, et servie telle quelle par le serveur local
bootstrapApplication(AppComponent, {
  providers: [
    { provide: RouteReuseStrategy, useClass: IonicRouteStrategy },
    provideIonicAngular({ mode: 'md' }),
    provideRouter(routes, withHashLocation()),
  ],
});
