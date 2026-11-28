import { Router } from 'express';
import { getCurrentStory, getStoryForEditor, upsertStory } from '../controllers/story.controller';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware';

const storyRouter = Router();
const adminOnly = [requireAuth, requireAdmin];

storyRouter.get('/stories/current', getCurrentStory);

storyRouter.get('/admin/story', adminOnly, getStoryForEditor);
storyRouter.put('/admin/story', adminOnly, upsertStory);

export default storyRouter;
