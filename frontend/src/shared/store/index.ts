import { configureStore } from '@reduxjs/toolkit'
import resumeReducer, { bindResumeSync, resumeSyncListener, setResumeSync } from '@resume/store/resumeStore'
import optimizationReducer from '@resume/store/optimizationStore'

export const LOCAL_PREVIEW_USER_ID = 'local-resume-preview'

const store = configureStore({
  reducer: {
    user: () => ({ userId: LOCAL_PREVIEW_USER_ID }),
    resume: resumeReducer,
    optimization: optimizationReducer,
  },
  middleware: getDefaultMiddleware => getDefaultMiddleware().prepend(resumeSyncListener.middleware),
})

bindResumeSync((uid, sync) => store.dispatch(setResumeSync({ uid, sync })))

export type RootState = ReturnType<typeof store.getState>
export type AppDispatch = typeof store.dispatch
export default store
