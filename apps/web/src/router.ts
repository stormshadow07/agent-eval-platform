import { createRouter, createWebHistory } from 'vue-router';
import ExperimentDetailView from './views/ExperimentDetailView.vue';
import ExperimentsView from './views/ExperimentsView.vue';
import LibraryView from './views/LibraryView.vue';
import NewExperimentView from './views/NewExperimentView.vue';
import TrialView from './views/TrialView.vue';

// `/experiments/new` is listed before `/experiments/:id` so "new" is not read as an id.
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'experiments', component: ExperimentsView },
    { path: '/experiments/new', name: 'new-experiment', component: NewExperimentView },
    { path: '/experiments/:id', name: 'experiment', component: ExperimentDetailView, props: true },
    { path: '/trials/:id', name: 'trial', component: TrialView, props: true },
    { path: '/library', name: 'library', component: LibraryView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
});
