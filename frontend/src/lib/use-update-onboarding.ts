import { useMutation } from '@apollo/client/react';
import { GET_ONBOARDING_STATE, UPDATE_ONBOARDING } from './graphql';

export function useUpdateOnboarding() {
  return useMutation(UPDATE_ONBOARDING, {
    update(cache, { data }) {
      if (data) {
        cache.writeQuery({
          query: GET_ONBOARDING_STATE,
          data: { onboardingState: data.updateOnboarding },
        });
      }
    },
  });
}
